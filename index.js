/**
 * Host half of dsh-answer-sidebar.
 *
 * Creates the answer child through the official subagent activation path, so
 * the child is registered in the parent's tree and the standard composer,
 * follow-ups and the sidebar chat all keep working. A hand-made Session that
 * merely carried `origin: 'subagent'` was hidden but undrivable ("subagent
 * membership in the active tree could not be verified").
 *
 * Default mode (`quote`) spawns a fresh child and hands it the quoted Turn
 * plus an explainer guard-rail. `full` uses the `fork` provider, which seeds
 * the child with the parent's completed-Turn prefix; that child tends to act
 * as a continuation of the project rather than an explainer, so it stays an
 * explicit advanced option.
 */
import { randomUUID } from 'node:crypto'

const CREATE_PATH = '/answer-sidebar/create'
const PROGRESS_PATH = '/answer-sidebar/progress'
const SYNC_PATH = '/answer-sidebar/sync'
const MAX_BODY = 1_000_000
const QUOTE_BUDGET = 3000
// Digest mode: below the threshold the child gets the record verbatim; above it
// the Host compresses with the parent's own model before the child ever starts.
const DIGEST_THRESHOLD = 24000
const DIGEST_CHUNK = 30000
const DIGEST_SYSTEM = [
  '你是内容压缩助手。把用户给出的对话记录压缩成要点清单。',
  '保留结论、关键事实、数字、决定与待办；不要添加评论；不要遗漏争议点。',
  '使用简体中文，控制在 800 字以内。',
].join('\n')
// Per-message ceiling for one sync batch. Coverage stays complete: the delta is
// spread across several child turns instead of being truncated.
const SYNC_STATE_PATH = '/answer-sidebar/sync/state'
const COVERAGE_PATH = '/answer-sidebar/coverage'
const ACTIVITY_PATH = '/answer-sidebar/activity'
const TURNS_PATH = '/answer-sidebar/turns'
const SYNC_BATCH_CHARS = 30000
// Cap per batch as well, because one huge Turn can monopolise a whole batch.
const SYNC_BATCH_TURNS = 5

function send(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(payload))
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('request body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function textOfBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * Text of one completed Turn: the last user/assistant exchange, each side
 * bounded so the child's first request stays small.
 * @param events - full session log events.
 * @param turnNumber - Turn to read.
 * @returns the quoted text, or an empty string for a Turn without text.
 */
/**
 * Collect every Turn's user/assistant text in ONE pass over the log.
 * @param events - full session log events.
 * @returns a Map from Turn number to its text parts, in log order.
 */
function turnTextParts(events) {
  const byTurn = new Map()
  let current
  const push = (turn, role, text) => {
    const parts = byTurn.get(turn)
    if (parts === undefined) byTurn.set(turn, [{ role, text }])
    else parts.push({ role, text })
  }
  for (const event of events) {
    if (event.type === 'turn/start' && typeof event.data?.turn === 'number') {
      current = event.data.turn
      continue
    }
    if (current === undefined) continue
    if (event.type === 'user/message') {
      const text = textOfBlocks(event.data?.content)
      // Host bookkeeping must never travel into a child: compaction checkpoints
      // describe the parent's own context window, and settlement notices are this
      // plugin's own subagent bookkeeping.
      const source = event.data?.source
      const bookkeeping = text.startsWith('This is an automatically generated checkpoint')
        || text.startsWith('Background subagent answer-')
        || (source !== null && source !== undefined && source.kind === 'subagent-settled')
      if (text !== '' && !bookkeeping) push(current, '用户', text)
    } else if (event.type === 'assistant/message') {
      const text = textOfBlocks(event.data?.message?.content)
      if (text !== '') push(current, '助手', text)
    }
  }
  return byTurn
}

/** Whether a Turn actually contains an answer worth quoting. */
function isQuotable(parts) {
  return parts !== undefined && parts.some(part => part.role === '助手')
}

/** Last user/assistant exchange, each side bounded. */
function formatQuote(parts) {
  const kept = parts.slice(-2)
  return kept
    .map(part => `${part.role}：${part.text.length > QUOTE_BUDGET ? `${part.text.slice(0, QUOTE_BUDGET)}…` : part.text}`)
    .join('\n\n')
}

/**
 * Resolve the quote by walking Turns from newest to oldest and stopping at the
 * first one with an assistant answer. Unbounded: the walk continues until an
 * answer exists, so a long tail of blocked turns cannot exhaust a fixed window.
 * A blocked Turn (rejected step, e.g. one of this plugin's own settlement
 * notices) carries a user message but no answer, and must never be quoted.
 * @param ctx - Host context with `sessionQuery`.
 * @param parentSessionId - source Session.
 * @param requested - Turn number supplied by the caller, if any.
 * @returns `{ turn, quote }`; both empty when the Session has no answered Turn.
 */
async function resolveQuote(ctx, parentSessionId, requested) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return { turn: undefined, quote: '' }
  let events = []
  try {
    const snapshot = await query.readSession(parentSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return { turn: undefined, quote: '' }
  }
  const byTurn = turnTextParts(events)

  // An explicit Turn wins only when it has an answer; otherwise fall through to
  // the newest answered Turn so the child never starts with an empty context.
  if (typeof requested === 'number' && Number.isFinite(requested)) {
    const parts = byTurn.get(requested)
    if (isQuotable(parts)) return { turn: requested, quote: formatQuote(parts) }
  }
  const turns = [...byTurn.keys()].sort((left, right) => right - left)
  for (const turn of turns) {
    const parts = byTurn.get(turn)
    if (isQuotable(parts)) return { turn, quote: formatQuote(parts) }
  }
  return { turn: undefined, quote: '' }
}

/**
 * Compose the child's first user message: guard-rail, optional quote, question.
 * @param question - what the user asked.
 * @param quote - quoted Turn text, possibly empty.
 * @returns the prompt text.
 */
function composePrompt(question, quote) {
  const guard = [
    '你是一个答疑助手，只回答上面这一个问题。',
    '不要接手、继续或推进主会话正在进行的工作，也不要向父会话发送消息。',
    '优先用引用的上下文作答；只有在缺关键信息、且调用工具能低成本补齐时才调用。',
    '默认不要产生副作用：不要修改或删除现有内容、不要安装软件、不要向父会话发消息；',
    '确需写操作时，先在回答里说明理由，并且只做最小必要改动。',
    '回答尽量精简：先给结论，再给必要的解释；不要复述整段引用。',
    '如果问题无法从引用的上下文得出答案，直接说明缺少什么，不要臆测。',
  ].join('\n')
  const quoted = quote === '' ? '' : `\n\n【本轮对话引用】\n${quote}`
  // The question comes FIRST: the Host derives the child Session's title from the
  // first message, and leading with the guard-rail produced titles like
  // "你是一个答疑助手，只回答下…".
  return `【问题】\n${question.trim()}${quoted}\n\n【回答要求】\n${guard}`
}

/**
 * Whether one step is carrying nothing but an answer child's settlement notice.
 * Such a step must not reach the model: the notice is Host bookkeeping, and a
 * waking follow-up would otherwise open a full parent turn for it.
 * @param message - user message entering the step.
 * @returns true for a notice produced by one of this plugin's children.
 */
function isAnswerSettlement(message) {
  const source = message !== null && message !== undefined ? message.source : undefined
  if (source === null || source === undefined || source.kind !== 'subagent-settled') return false
  const blocks = Array.isArray(message.content) ? message.content : []
  const text = blocks
    .filter(block => block !== null && block !== undefined && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ')
  // Our children are always named `answer-<uuid8>` by this plugin.
  return text.startsWith('Background subagent answer-')
}

/**
 * Last Turn of one Session that actually has an assistant answer. Turns killed by
 * the pre-step gate carry no answer and must not move this number.
 * Used only as the "how far has the parent moved" reference for the panel.
 * @param ctx - Host context with `sessionQuery`.
 * @param sessionId - Session to inspect.
 * @returns the last finished Turn number, or undefined.
 */
async function lastAnsweredTurn(ctx, sessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  try {
    const snapshot = await query.readSession(sessionId)
    const events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events)
      ? snapshot.events
      : []
    const byTurn = turnTextParts(events)
    let top
    for (const turn of byTurn.keys()) {
      if (!isQuotable(byTurn.get(turn))) continue
      if (top === undefined || turn > top) top = turn
    }
    return top
  } catch (_unreadable) {
    return undefined
  }
}

/**
 * Compose the delta between the child's snapshot Turn and the parent's latest
 * content, as per-Turn items in chronological order. NOTHING is dropped here;
 * the caller batches the items into messages of bounded size.
 * @param ctx - Host context with `sessionQuery`.
 * @param parentSessionId - source Session.
 * @param fromTurn - Turn the child's snapshot stopped at (exclusive).
 * @returns `{ items, count, first, last, chars }`; empty when nothing is newer.
 */
async function buildDelta(ctx, parentSessionId, fromTurn) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return { items: [], count: 0, chars: 0 }
  let events = []
  try {
    const snapshot = await query.readSession(parentSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return { items: [], count: 0, chars: 0 }
  }
  const byTurn = turnTextParts(events)
  // Only Turns that carry text: a Turn killed by the pre-step gate (or one that
  // only ran tools) has nothing to hand over, and counting it made every sync
  // look one Turn behind the moment it finished.
  const turns = [...byTurn.keys()]
    .filter(turn => typeof fromTurn !== 'number' || turn > fromTurn)
    .filter(turn => {
      // Same criterion as `lastAnsweredTurn`: a Turn with only a user message has
      // no answer to hand over and must not inflate the delta.
      const parts = byTurn.get(turn)
      return Array.isArray(parts) && isQuotable(parts)
    })
    .sort((left, right) => left - right)

  const items = []
  let chars = 0
  for (const turn of turns) {
    const body = byTurn.get(turn).map(part => part.role + '：' + part.text).join('\n')
    items.push({ turn, body })
    chars += body.length
  }
  return { items, count: items.length, chars }
}

/** Split chronological items into batches bounded by characters AND Turn count. */
function batchItems(items, charLimit, turnLimit) {
  const batches = []
  let current = { items: [], chars: 0 }
  for (const item of items) {
    const size = item.body.length + 16
    const full = current.chars + size > charLimit || current.items.length >= turnLimit
    if (current.items.length > 0 && full) {
      batches.push(current)
      current = { items: [], chars: 0 }
    }
    current.items.push(item)
    current.chars += size
  }
  if (current.items.length > 0) batches.push(current)
  return batches
}

/**
 * Ids of the Sessions that really exist under one parent. The parent's catalog
 * is append-only, so a deleted child keeps its creation record there; only the
 * catalog listing tells the truth about what is still openable.
 * @param ctx - Host context with `sessionQuery`.
 * @param parentSessionId - parent Session to filter by.
 * @returns existing child Session ids, or undefined when the query is unavailable.
 */
async function existingChildren(ctx, parentSessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  try {
    const records = await query.listSessions()
    const ids = []
    for (const record of records) {
      const header = record !== null && record !== undefined ? record.header : undefined
      const id = record !== null && record !== undefined && record.sessionId !== undefined
        ? record.sessionId
        : (header !== undefined && header !== null ? header.id : undefined)
      const parent = header !== undefined && header !== null ? header.parentSession : undefined
      if (typeof id === 'string' && parent === parentSessionId) ids.push(id)
    }
    return ids
  } catch (_unreadable) {
    return undefined
  }
}

/**
 * Which parent Turns a child really carries, read from the child's own log by
 * looking for the `【第 N 轮】` markers this plugin writes into sync messages.
 * This is the only trustworthy source: earlier client versions overwrote their
 * local record with a single Turn.
 * @param ctx - Host context with `sessionQuery`.
 * @param childSessionId - the answer child to inspect.
 * @returns compressed `[[first,last],...]`, or undefined when unreadable.
 */
async function childCoverage(ctx, childSessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  try {
    const snapshot = await query.readSession(childSessionId)
    const events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
    const turns = new Set()
    for (const event of events) {
      if (event.type !== 'user/message') continue
      const text = textOfBlocks(event.data?.content)
      if (text === '') continue
      for (const match of text.matchAll(/【第 (\d+) 轮】/g)) {
        const turn = Number(match[1])
        if (Number.isFinite(turn)) turns.add(turn)
      }
    }
    const sorted = [...turns].sort((left, right) => left - right)
    const ranges = []
    for (const turn of sorted) {
      const last = ranges[ranges.length - 1]
      if (last !== undefined && turn === last[1] + 1) last[1] = turn
      else ranges.push([turn, turn])
    }
    return ranges
  } catch (_unreadable) {
    return undefined
  }
}

/**
 * The Turns a draft may quote: every Turn whose assistant side has text, with a
 * short snippet of each side so the picker is readable without opening anything.
 * @param ctx - Host context with `sessionQuery`.
 * @param parentSessionId - source Session.
 * @param limit - keep only the newest N Turns.
 * @returns `{ turns, total }` with `{ turn, user, assistant }` items.
 */
async function quotableTurns(ctx, parentSessionId, limit) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return { turns: [], total: 0 }
  let events = []
  try {
    const snapshot = await query.readSession(parentSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return { turns: [], total: 0 }
  }
  const byTurn = turnTextParts(events)
  const snippet = text => text.replace(/\s+/g, ' ').trim().slice(0, 70)
  const picked = []
  for (const turn of [...byTurn.keys()].sort((left, right) => left - right)) {
    const parts = byTurn.get(turn)
    if (!isQuotable(parts)) continue
    const userText = parts.filter(part => part.role === '用户').map(part => part.text).join(' ')
    const assistantText = parts.filter(part => part.role === '助手').map(part => part.text).join(' ')
    picked.push({ turn, user: snippet(userText), assistant: snippet(assistantText) })
  }
  const capped = typeof limit === 'number' && limit > 0 ? picked.slice(-limit) : picked
  return { turns: capped, total: picked.length }
}

/**
 * Compress arbitrary text with the parent's own model, through the plugin-visible
 * `llm` service. Returns undefined when the call cannot be made, so the caller
 * can fall back to sending the record verbatim instead of losing content.
 * @param ctx - Host context with `llm`.
 * @param selection - `{ provider, model }` taken from the parent Agent.
 * @param text - content to compress.
 * @returns the summary, or undefined on failure.
 */
async function summarizeText(ctx, selection, text) {
  const llm = ctx.get('llm')
  if (llm === undefined || selection === null || selection === undefined) return undefined
  if (typeof selection.provider !== 'string' || typeof selection.model !== 'string') return undefined
  try {
    let output = ''
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      system: DIGEST_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      maxTokens: 1600,
      signal: new AbortController().signal,
    })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') output += chunk.text
    }
    return output.trim() === '' ? undefined : output.trim()
  } catch (_failed) {
    return undefined
  }
}

/**
 * The chip prefill is a fixed instruction wrapper; the useful part is the text
 * after it, which is what the user actually asked about.
 */
const CHIP_PREFIX = /^解释下面这段内容[，,：:]\s*(先给结论[，,]\s*再解释关键概念[：:])?\s*/

/**
 * Title for an answer child: the user's own question, minus the chip wrapper and
 * terminal punctuation. The Host's own derivation gives up on large digest
 * prompts and falls back to "【问题】 … 【主会话记录", so naming the child here is
 * both shorter and stable.
 * @param question - the question the child was created with.
 * @returns the title to apply, or an empty string when nothing usable remains.
 */
function titleFromQuestion(question) {
  if (typeof question !== 'string') return ''
  const stripped = question
    .replace(CHIP_PREFIX, '')
    .replace(/\s+/g, ' ')
    .replace(/[。.！!？?；;，,]+$/u, '')
    .trim()
  return stripped.slice(0, 24)
}

/**
 * Titles the Host itself degrades to when the provider's 4096-byte input budget
 * is exceeded: the raw prefix of the first human message.
 */
const PREFIX_FALLBACK = /^(【问题】|【主会话|你是一个答疑助手|解释下面这段内容|你在 Windows 上)/

/**
 * Whether a title is the deterministic prefix fallback rather than a summary.
 * @param title - projected title.
 * @returns true for prefix fallbacks.
 */
function isPrefixFallbackTitle(title) {
  return PREFIX_FALLBACK.test(title.trim())
}

/** How long the Host's own summariser gets before the question title takes over. */
const TITLE_GRACE_MS = 6000

/**
 * Give the Host's title provider a chance to summarise within its own budget,
 * then fall back to the user's question. Running this twice (creation and
 * settlement) is harmless: an acceptable title short-circuits the rename.
 * @param ctx - Host context with sessionTitle, sessions and sessionController.
 * @param childSessionId - the answer child.
 * @param question - the question the child was created with.
 * @returns true when a usable title is in place.
 */
async function ensureChildTitle(ctx, childSessionId, question) {
  const desired = titleFromQuestion(question)
  if (desired === '') return false
  const titles = ctx.get('sessionTitle')
  const sessions = ctx.get('sessions')
  const deadline = Date.now() + TITLE_GRACE_MS
  if (titles !== undefined && sessions !== undefined) {
    while (Date.now() < deadline) {
      const live = sessions.get(childSessionId)
      if (live === undefined) break
      const current = titles.get(live)?.title ?? ''
      // The provider won: keep its summary instead of the question prefix.
      if (current !== '' && !isPrefixFallbackTitle(current)) return true
      await new Promise(resolve => setTimeout(resolve, 400))
    }
    const live = sessions.get(childSessionId)
    if (live !== undefined) {
      try {
        titles.rename(live, desired)
        ctx.logger?.info?.(`[answer-sidebar] titled ${childSessionId} -> "${desired}"`)
        return true
      } catch (error) {
        ctx.logger?.warn?.(`[answer-sidebar] direct rename failed for ${childSessionId}: ${String(error)}`)
      }
    }
  }
  const controller = ctx.get('sessionController')
  if (controller === undefined) return false
  try {
    await controller.rename({ sessionId: childSessionId, title: desired })
    ctx.logger?.info?.(`[answer-sidebar] controller titled ${childSessionId} -> "${desired}"`)
    return true
  } catch (error) {
    ctx.logger?.warn?.(`[answer-sidebar] controller rename failed for ${childSessionId}: ${String(error)}`)
    return false
  }
}

/**
 * Prompt for a search child: one Turn of context up front, and a tool it may
 * call when that context cannot answer the question.
 * @param question - the user's question.
 * @param lastTurn - most recent answered Turn, or an empty string.
 * @returns the prompt text.
 */
function composeSearchPrompt(question, lastTurn) {
  const guard = [
    '你是一个答疑助手，只回答上面这一个问题。',
    '不要接手、继续或推进主会话正在进行的工作，也不要向父会话发送消息。',
    '先判断现有上下文（问题本身与下面的最后一轮）是否足以回答。',
    '不足以回答时，调用 answer_search 工具：用关键词检索主会话的段落，可多次换关键词；',
    '不要使用 session_search / session_event_search 等全局检索工具：它们返回会话列表或整轮记录，而不是主会话段落。',
    '最多调用 answer_search 3 次；一旦检索到的段落足以回答，就停止检索并直接作答。',
    '用中文回答（除非问题本身是其他语言）。',
    '只依据检索返回的原文作答，工具返回的是相关段落而不是整轮对话。',
    '检索后仍然不足，直接说明缺少什么，不要臆测。',
    '回答尽量精简：先给结论，再给必要的解释。',
  ].join('\n')
  const context = lastTurn === '' ? '' : `\n\n【主会话最后一轮】\n${lastTurn}`
  return `【问题】\n${question.trim()}${context}\n\n【回答要求】\n${guard}`
}


/**
 * Most recent answered Turn, rendered for the search mode's initial context.
 * @param ctx - Host context.
 * @param parentSessionId - source Session.
 * @returns a labelled Turn body, or an empty string.
 */
async function lastTurnText(ctx, parentSessionId) {
  const delta = await buildDelta(ctx, parentSessionId, 0)
  const items = Array.isArray(delta.items) ? delta.items : []
  const last = items[items.length - 1]
  if (last === undefined) return ''
  return `第 ${last.turn} 轮\n${String(last.body).slice(0, 4000)}`
}

/**
 * Build the context a digest child receives: the whole answered history when it
 * is small, otherwise a hierarchical summary of it.
 * @param ctx - Host context.
 * @param parentSessionId - source Session.
 * @param selection - model route for compression.
 * @returns `{ text, count, summarized }`.
 */
async function buildDigest(ctx, parentSessionId, selection) {
  const delta = await buildDelta(ctx, parentSessionId, 0)
  if (delta.items.length === 0) return { text: '', count: 0, summarized: false }
  const joined = delta.items.map(item => `【第 ${item.turn} 轮】\n${item.body}`).join('\n\n')
  if (joined.length <= DIGEST_THRESHOLD) return { text: joined, count: delta.items.length, summarized: false }

  const summaries = []
  for (let offset = 0; offset < joined.length; offset += DIGEST_CHUNK) {
    const summary = await summarizeText(ctx, selection, joined.slice(offset, offset + DIGEST_CHUNK))
    // A failed compression must not silently drop content: send it all instead.
    if (summary === undefined) return { text: joined, count: delta.items.length, summarized: false }
    summaries.push(summary)
  }
  let merged = summaries.join('\n\n')
  if (merged.length > DIGEST_THRESHOLD) {
    const second = await summarizeText(ctx, selection, merged)
    if (second !== undefined) merged = second
  }
  return { text: merged, count: delta.items.length, summarized: true }
}

/**
 * Compose the digest child's first message: question first (so the Session title
 * summarises the question), then the compressed parent history.
 * @param question - what the user asked.
 * @param context - digest text, possibly empty.
 * @param summarized - whether the context was compressed.
 * @returns the prompt text.
 */
function composeDigestPrompt(question, context, summarized) {
  const guard = [
    '你是一个答疑助手，只回答上面这一个问题。',
    '下面是主会话到目前为止的' + (summarized ? '摘要' : '记录') + '，仅作为背景，不要接着推进主会话的工作。',
    '不要向父会话发送消息；回答尽量精简。',
    '除非确有必要，否则不要调用工具；确实要动手时，先说明理由并只做最小必要改动，避免副作用。',
    '如果摘要不足以回答，直接说明缺少什么，不要臆测。',
  ].join('\n')
  const heading = summarized ? '【主会话进展摘要】' : '【主会话记录】'
  const body = context === '' ? '（主会话暂无可用内容）' : context
  return `【问题】\n${question.trim()}\n\n${heading}\n${body}\n\n【回答要求】\n${guard}`
}

/**
 * The instant of the child's last OWN answer: an assistant message whose
 * preceding user message was not one of this plugin's injected sync prompts, so
 * syncing never reorders a "recent activity" sort.
 * @param ctx - Host context with `sessionQuery`.
 * @param childSessionId - the answer child to inspect.
 * @returns epoch milliseconds, or undefined when unknown.
 */
async function childOwnActivity(ctx, childSessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  try {
    const snapshot = await query.readSession(childSessionId)
    const events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
    let lastInjected = false
    let last
    for (const event of events) {
      if (event.type === 'user/message') {
        const text = textOfBlocks(event.data?.content)
        const source = event.data?.source
        lastInjected = text.includes('【主会话新增上下文')
          || (source !== null && source !== undefined && source.kind === 'subagent-settled')
        continue
      }
      if (event.type === 'assistant/message' && !lastInjected && typeof event.time === 'number') {
        last = event.time
      }
    }
    return last
  } catch (_unreadable) {
    return undefined
  }
}

/**
 * Find the Turn whose text contains a selection. A chip click sends the selected
 * text without a Turn number, and quoting "the latest Turn" was wrong whenever
 * the selection came from an older one.
 * @param ctx - Host context with `sessionQuery`.
 * @param parentSessionId - source Session.
 * @param selection - selected text (already trimmed by the client).
 * @returns `{ turn, quote }`, or undefined when no Turn carries it.
 */
async function locateSelectionTurn(ctx, parentSessionId, selection) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  const needle = selection.trim().slice(0, 80)
  if (needle.length < 2) return undefined
  let events = []
  try {
    const snapshot = await query.readSession(parentSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return undefined
  }
  const byTurn = turnTextParts(events)
  let found
  for (const turn of [...byTurn.keys()].sort((left, right) => left - right)) {
    const parts = byTurn.get(turn)
    if (!Array.isArray(parts) || !isQuotable(parts)) continue
    const text = parts.map(part => part.text).join('\n')
    if (text.includes(needle)) {
      found = turn
      break
    }
  }
  if (found === undefined) return undefined
  return { turn: found, quote: formatQuote(byTurn.get(found)) }
}

/**
 * Start one answer child and hand its identity back to the caller.
 * @param ctx - Host context carrying `agents`, `subagents`, and `sessionQuery`.
 * @param request - `{ parentSessionId, mode, question, turn?, quote?, label? }`.
 * @returns the child Session identity.
 */
async function startAnswerChild(ctx, request) {
  const agents = ctx.get('agents')
  const subagents = ctx.get('subagents')
  if (agents === undefined || subagents === undefined) throw new Error('subagent services are unavailable')
  if (typeof request.parentSessionId !== 'string' || request.parentSessionId === '') {
    throw new Error('parentSessionId is required')
  }
  if (typeof request.question !== 'string' || request.question.trim() === '') {
    throw new Error('question is required')
  }

  const parent = agents.get(request.parentSessionId)
  if (parent === undefined) {
    throw new Error('主会话当前不是活动状态，无法创建答疑子会话')
  }
  // No nesting: a child's Turns are the answer prompt, not the main conversation,
  // so spans, sync and "补全历史" would all be meaningless one level down.
  if (parent.session?.header?.origin === 'subagent') {
    throw new Error('答疑子会话内不能再创建子会话；请回到主会话使用')
  }

  const mode = request.mode === 'full'
    ? 'full'
    : (request.mode === 'digest' ? 'digest' : (request.mode === 'search' ? 'search' : 'quote'))
  // An explicit selection wins over the Turn quote: the user pointed at the
  // exact text they want explained. Otherwise quote a Turn that actually
  // carries text — a blocked Turn has nothing to quote.
  const selected = typeof request.quote === 'string' ? request.quote.trim() : ''
  const selection = typeof request.selection === 'string' ? request.selection.trim() : ''
  let quote = ''
  let effectiveTurn = typeof request.turn === 'number' ? request.turn : undefined
  if (selected !== '') {
    quote = selected.slice(0, QUOTE_BUDGET)
  } else if (typeof request.turn === 'number' && mode === 'quote') {
    // The chip reads the exact Turn from the transcript DOM; trust it.
    const resolved = await resolveQuote(ctx, request.parentSessionId, request.turn)
    quote = resolved.quote
    effectiveTurn = resolved.turn
  } else if (selection !== '' && mode === 'quote') {
    // A selection from an older Turn must quote THAT Turn, not the newest one.
    const located = await locateSelectionTurn(ctx, request.parentSessionId, selection)
    if (located === undefined) {
      // Not locatable: hand over the selection itself rather than quoting an
      // unrelated newer Turn, which is what made the pane look "stuck on latest".
      quote = selection.slice(0, QUOTE_BUDGET)
    } else {
      quote = located.quote
      effectiveTurn = located.turn
    }
  } else if (mode === 'quote') {
    const resolved = await resolveQuote(ctx, request.parentSessionId, request.turn)
    quote = resolved.quote
    effectiveTurn = resolved.turn
  }

  // Full inheritance seeds every completed Turn at creation, so its snapshot is
  // the parent's LAST completed Turn — not the Turn the user happened to click.
  // Labelling it "第 N 轮" made it look stale right after creation.
  let seededTurn
  if (mode === 'full') {
    seededTurn = await lastAnsweredTurn(ctx, request.parentSessionId)
    if (typeof seededTurn === 'number') effectiveTurn = seededTurn
  }
  let digestText = ''
  let digestSummarized = false
  if (mode === 'digest') {
    const digest = await buildDigest(ctx, request.parentSessionId, parent.modelSelection)
    digestText = digest.text
    digestSummarized = digest.summarized
    const latest = await lastAnsweredTurn(ctx, request.parentSessionId)
    if (typeof latest === 'number') effectiveTurn = latest
  }
  let searchContext = ''
  if (mode === 'search') {
    const latest = await lastAnsweredTurn(ctx, request.parentSessionId)
    if (typeof latest === 'number') effectiveTurn = latest
    searchContext = await lastTurnText(ctx, request.parentSessionId)
  }
  const fallbackLabel = mode === 'full'
    ? '答疑 · 完整继承'
    : (mode === 'search'
      ? '答疑 · 自动搜索'
      : (mode === 'digest'
        ? `答疑 · 全文摘要${digestSummarized ? '' : '（原文）'}`
        : (typeof effectiveTurn === 'number'
          ? `答疑 · 第 ${effectiveTurn} 轮`
          : (selection !== '' ? '答疑 · 选区' : '答疑'))))
  // Search children get a reserved Session id: the scoped tool must be
  // registered during agent/created, before startActivation returns.
  const reservedId = mode === 'search' ? randomUUID() : undefined
  if (reservedId !== undefined) searchChildren.add(reservedId)
  let activation
  try {
    activation = await subagents.startActivation({
    provider: mode === 'full' ? 'fork' : 'spawn',
    label: typeof request.label === 'string' && request.label !== '' ? request.label : fallbackLabel,
    name: `answer-${randomUUID().slice(0, 8)}`,
    prompt: [{
      type: 'text',
      text: mode === 'digest'
        ? composeDigestPrompt(request.question, digestText, digestSummarized)
        : (mode === 'search'
          ? composeSearchPrompt(request.question, searchContext)
          : composePrompt(request.question, quote)),
    }],
    parent,
    signal: new AbortController().signal,
    // The child's answer must never travel back into the parent's context.
    delivery: 'caller',
    ...(reservedId !== undefined ? { childId: reservedId } : {}),
    })
  } catch (error) {
    if (reservedId !== undefined) searchChildren.delete(reservedId)
    throw error
  }

  const childId = activation.childId
  answerChildren.set(childId, request.parentSessionId)
  if (mode === 'search') searchChildren.add(childId)
  void ensureChildTitle(ctx, childId, request.question).catch(() => undefined)
  // Holding the activation past settlement buys nothing: the Host removes its
  // own residency when the run settles (manager.ts:1102), so a later follow-up
  // always takes the restore path with the default `parent` delivery. The
  // prompt-side settlement note is what keeps the parent model from misreading
  // those records.
  activation.result.then(
    () => {
      // The Host title derivation gives up on large digest prompts; name the child
      // after the question instead so every context mode reads the same. A second
      // attempt only happens when the first one was rejected.
      void ensureChildTitle(ctx, childId, request.question).catch(() => undefined)
    },
    () => undefined,
  ).finally(() => {
    void Promise.resolve(activation.dispose()).catch(() => undefined)
  })
  return { sessionId: childId, turn: effectiveTurn }
}

/**
 * One-line prompt context so the parent model never mistakes an answer child's
 * settlement notice for a delegated task result. The notice itself is Host
 * bookkeeping and cannot be suppressed for restored (non-resident) children.
 */
const SETTLEMENT_NOTE = [
  '对话里可能出现「Background subagent … finished」这类子代理结算记录。',
  '若其主题属于答疑子会话，它只是该子会话的结算记录，不代表主会话存在未完成的委派，',
  '也不要向用户转述或据此改变回答；只有用户主动问起时才需要解释。',
].join('')


/**
 * Register the creation route next to the web carrier.
 * @param ctx - Host context of this plugin row.
 */
/** Children created in search mode; the sync routes must reject them. */
const searchChildren = new Set()
/** Per-Agent disposer of the scoped parent-search tool. */
const agentScopedTool = new WeakMap()

/**
 * Whether a child was created in search mode. The in-memory set covers the
 * current process; after a restart the parent catalog label is the durable
 * source ("答疑 · 自动搜索").
 * @param ctx - Host context with sessionQuery.
 * @param parentSessionId - parent Session.
 * @param childSessionId - candidate child.
 * @returns true when the child uses the search mode.
 */
async function isSearchChild(ctx, parentSessionId, childSessionId) {
  if (searchChildren.has(childSessionId)) return true
  const query = ctx.get('sessionQuery')
  if (query === undefined) return false
  try {
    const snapshot = await query.readSession(parentSessionId)
    const events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
    for (const event of events) {
      if (event.type !== 'subagent/catalog') continue
      const id = event.data?.childId ?? event.data?.id
      if (id !== childSessionId) continue
      const label = typeof event.data?.label === 'string' ? event.data.label : ''
      return label.includes('自动搜索')
    }
  } catch (_unreadable) {
    return false
  }
  return false
}

/** Answer children allowed to call the parent-search tool, with their parent. */
const answerChildren = new Map()

const SEARCH_TOOL = 'answer_search'

/**
 * The parent Session of an answer child, from the registry or the live header.
 * @param ctx - Host context with sessions.
 * @param childId - candidate caller.
 * @returns the parent id, or undefined when the caller is not an answer child.
 */
function parentOfChild(ctx, childId) {
  const known = answerChildren.get(childId)
  if (typeof known === 'string') return known
  const live = ctx.get('sessions')?.get?.(childId)
  const parent = live?.header?.parentSession
  return typeof parent === 'string' ? parent : undefined
}

/**
 * Split the parent's answered Turns into labelled paragraphs. The tool returns
 * paragraphs rather than whole Turns so a search cannot flood the child.
 * @param ctx - Host context with sessionQuery.
 * @param parentSessionId - source Session.
 * @returns labelled paragraphs in Turn order.
 */
async function parentParagraphs(ctx, parentSessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return []
  let events = []
  try {
    const snapshot = await query.readSession(parentSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return []
  }
  const paragraphs = []
  for (const [turn, parts] of [...turnTextParts(events).entries()].sort((left, right) => left[0] - right[0])) {
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      const pieces = String(part.text ?? '').split(/\n{2,}/)
      for (const piece of pieces) {
        const text = piece.trim()
        if (text.length >= 20) paragraphs.push({ turn, role: part.role, text })
      }
    }
  }
  return paragraphs
}

/**
 * Keyword search over the parent's paragraphs.
 * @param ctx - Host context.
 * @param parentSessionId - source Session.
 * @param queryText - keywords from the child.
 * @param limit - maximum paragraphs to return.
 * @returns matched paragraphs, best first.
 */
async function searchParent(ctx, parentSessionId, queryText, limit) {
  const trimmed = queryText.trim()
  if (trimmed.length < 2) return []
  const terms = [...new Set(trimmed.split(/[\s,，。；;、:：!！?？]+/).filter(term => term.length >= 2))]
  if (terms.length <= 1) {
    const chars = [...trimmed.replace(/\s+/g, '')]
    for (let index = 0; index + 1 < chars.length; index += 1) terms.push(chars[index] + chars[index + 1])
  }
  const paragraphs = await parentParagraphs(ctx, parentSessionId)
  const scored = []
  for (const paragraph of paragraphs) {
    let score = 0
    for (const term of terms) {
      if (term !== '' && paragraph.text.includes(term)) score += 1
    }
    if (score > 0) scored.push({ ...paragraph, score })
  }
  scored.sort((left, right) => right.score - left.score || left.turn - right.turn)
  return scored.slice(0, Math.max(1, Math.min(limit, 5)))
}

/**
 * Render matched paragraphs for the model, bounded in characters.
 * @param hits - matched paragraphs.
 * @returns the tool text.
 */
function renderHits(hits) {
  let total = 0
  const blocks = []
  for (const hit of hits) {
    const body = hit.text.length > 700 ? `${hit.text.slice(0, 700)}…` : hit.text
    const block = `【第 ${hit.turn} 轮 · ${hit.role}】\n${body}`
    if (total + block.length > 2500) break
    total += block.length
    blocks.push(block)
  }
  return blocks.join('\n\n')
}

/**
 * Definition of the parent-search tool. It is registered only into a search
 * child's own Agent scope (agent.ctx.tools), never globally, so main Sessions
 * and unrelated Agents never see it in their tool lists.
 * @param ctx - Host context carrying the plugin services.
 * @returns the tool definition.
 */
function buildAnswerSearchTool(ctx) {
  return {
    name: SEARCH_TOOL,
    description: '在主会话里按关键词检索相关段落（仅答疑子会话可用）。返回命中的段落而不是整轮对话，可换关键词多次调用。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，多个用空格分隔' },
        limit: { type: 'integer', minimum: 1, maximum: 5, description: '返回段落数，默认 3' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' }, hits: { type: 'integer' } },
        required: ['text'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value !== null && typeof value === 'object' && typeof value.text === 'string' ? value.text : '',
      }],
    },
    async execute(args, exec) {
      const caller = exec?.agent?.id
      const parentId = typeof caller === 'string' ? parentOfChild(ctx, caller) : undefined
      if (parentId === undefined) throw new Error('该工具只对答疑子会话开放')
      const queryText = args !== null && typeof args === 'object' && typeof args.query === 'string' ? args.query : ''
      const limit = args !== null && typeof args === 'object' && typeof args.limit === 'number' ? args.limit : 3
      const hits = await searchParent(ctx, parentId, queryText, limit)
      const text = hits.length === 0
        ? '没有检索到相关段落。可以换更短或更通用的关键词再试。'
        : renderHits(hits)
      return { text, hits: hits.length }
    },
  }
}

export function apply(ctx) {
  ctx.inject(['webServer', 'agents', 'subagents'], (scoped) => {
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: CREATE_PATH,
      handler: (request, response) => {
        if ((request.method ?? 'GET') !== 'POST') {
          send(response, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        readBody(request).then(async (text) => {
          let payload
          try {
            payload = JSON.parse(text)
          } catch {
            send(response, 400, { ok: false, error: 'invalid-json' })
            return
          }
          try {
            const created = await startAnswerChild(scoped, payload)
            send(response, 200, { ok: true, sessionId: created.sessionId, turn: created.turn })
          } catch (error) {
            const message = error !== null && typeof error === 'object' && typeof error.message === 'string'
              ? error.message
              : String(error)
            // Client-side mistakes (nesting, missing parent, empty question) are
            // 4xx; only an unexpected failure stays a 500.
            const rejection = /答疑子会话内不能再创建|parentSessionId is required|question is required|主会话当前不是活动状态/.test(message)
            send(response, rejection ? 400 : 500, { ok: false, error: message })
          }
        }, error => send(response, 400, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: answer child creation')

    // Read-only: how far the parent has moved, so the panel can show lag.
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: PROGRESS_PATH,
      handler: (request, response) => {
        let parent
        try {
          parent = new URL(request.url ?? '/', 'http://localhost').searchParams.get('parent')
        } catch (_badUrl) {
          parent = null
        }
        if (typeof parent !== 'string' || parent === '') {
          send(response, 400, { ok: false, error: 'parent is required' })
          return
        }
        lastAnsweredTurn(scoped, parent).then(
          async (turn) => {
            const children = await existingChildren(scoped, parent)
            send(response, 200, {
              ok: true,
              turn: typeof turn === 'number' ? turn : null,
              ...(children === undefined ? {} : { children }),
            })
          },
          error => send(response, 500, { ok: false, error: String(error) }),
        )
      },
    }), 'answer-sidebar: parent progress')

    // One-off measurement used only to seed x/y for children created before the
    // span was tracked locally. Never called on every panel open.
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: COVERAGE_PATH,
      handler: (request, response) => {
        let requested
        try {
          requested = new URL(request.url ?? '/', 'http://localhost').searchParams.get('children')
        } catch (_badUrl) {
          requested = null
        }
        const ids = typeof requested === 'string' && requested !== '' ? requested.split(',').slice(0, 40) : []
        const measure = async () => {
          const coverage = {}
          for (const childId of ids) {
            if (childId === '') continue
            const ranges = await childCoverage(scoped, childId)
            if (ranges !== undefined && ranges.length > 0) coverage[childId] = ranges
          }
          send(response, 200, { ok: true, coverage })
        }
        measure().catch(error => send(response, 500, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: coverage seed')

    // Reference picker: the Turns a draft can quote, newest first.
    // Own-activity timestamps for the "recent message" sort.
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: ACTIVITY_PATH,
      handler: (request, response) => {
        let requested
        try {
          requested = new URL(request.url ?? '/', 'http://localhost').searchParams.get('children')
        } catch (_badUrl) {
          requested = null
        }
        const ids = typeof requested === 'string' && requested !== '' ? requested.split(',').slice(0, 40) : []
        const measure = async () => {
          const activity = {}
          for (const childId of ids) {
            if (childId === '') continue
            const at = await childOwnActivity(scoped, childId)
            if (typeof at === 'number') activity[childId] = at
          }
          send(response, 200, { ok: true, activity })
        }
        measure().catch(error => send(response, 500, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: own activity')

    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: TURNS_PATH,
      handler: (request, response) => {
        let parent
        let limit
        try {
          const params = new URL(request.url ?? '/', 'http://localhost').searchParams
          parent = params.get('parent')
          limit = Number(params.get('limit'))
        } catch (_badUrl) {
          parent = null
          limit = undefined
        }
        if (typeof parent !== 'string' || parent === '') {
          send(response, 400, { ok: false, error: 'parent is required' })
          return
        }
        quotableTurns(scoped, parent, Number.isFinite(limit) ? limit : 40)
          .then(result => send(response, 200, { ok: true, ...result }))
          .catch(error => send(response, 500, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: quotable turns')

    // Delta sync runs as a job: POST starts it and GET /sync/state reports
    // progress, so the pane can show "2/3 批" and resume a failed run instead of
    // resending everything.
    const syncJobs = new Map()
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: SYNC_PATH,
      handler: (request, response) => {
        if ((request.method ?? 'GET') !== 'POST') {
          send(response, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        readBody(request).then(async (raw) => {
          let payload
          try {
            payload = JSON.parse(raw)
          } catch {
            send(response, 400, { ok: false, error: 'invalid-json' })
            return
          }
          const parentSessionId = payload !== null && typeof payload.parentSessionId === 'string' ? payload.parentSessionId : ''
          const childSessionId = payload !== null && typeof payload.childSessionId === 'string' ? payload.childSessionId : ''
          // `full` repairs holes left by older, budget-limited syncs: it starts
          // from Turn 1 instead of trusting the client's snapshot Turn.
          const full = payload !== null && payload.full === true
          const fromTurn = full
            ? 0
            : (payload !== null && typeof payload.fromTurn === 'number' ? payload.fromTurn : undefined)
          // Repair mode: cap the delta at the child's current coverage end, so a
          // hole-filling run never drags in Turns the child was not meant to see.
          const toTurn = payload !== null && typeof payload.toTurn === 'number' ? payload.toTurn : undefined
          if (childSessionId !== '' && await isSearchChild(scoped, parentSessionId, childSessionId)) {
            send(response, 409, {
              ok: false,
              error: 'search-mode',
              message: '「自动搜索」子会话按需检索主会话，没有固定覆盖区间，因此不支持同步与补全历史',
            })
            return
          }
          try {
            const agents = scoped.get('agents')
            const subagents = scoped.get('subagents')
            if (agents === undefined || subagents === undefined) throw new Error('subagent services are unavailable')
            const parent = agents.get(parentSessionId)
            if (parent === undefined) throw new Error('主会话当前不是活动状态')

            const delta = await buildDelta(scoped, parentSessionId, fromTurn)
            const items = typeof toTurn === 'number'
              ? delta.items.filter(item => item.turn <= toTurn)
              : delta.items
            if (items.length === 0) {
              send(response, 200, { ok: true, count: 0, batches: 0, jobId: null })
              return
            }
            const batches = batchItems(items, SYNC_BATCH_CHARS, SYNC_BATCH_TURNS)
            const job = {
              id: randomUUID(),
              total: batches.length,
              done: 0,
              status: 'running',
              error: null,
              resumeFrom: null,
              deliveredLast: null,
            }
            if (syncJobs.size >= 20) syncJobs.delete(syncJobs.keys().next().value)
            syncJobs.set(job.id, job)

            send(response, 200, {
              ok: true,
              jobId: job.id,
              count: items.length,
              batches: batches.length,
              first: items[0].turn,
              last: items[items.length - 1].turn,
              chars: delta.chars,
            })

            // Runs after the response; the pane follows it through /sync/state.
            void (async () => {
              for (let index = 0; index < batches.length; index += 1) {
                const batch = batches[index]
                const first = batch.items[0].turn
                const last = batch.items[batch.items.length - 1].turn
                const header = [
                  `【主会话新增上下文 · 第 ${index + 1}/${batches.length} 批】本批覆盖第 ${first}–${last} 轮（总计 ${items.length} 轮，约 ${Math.round(delta.chars / 1000)}k 字）。`,
                  '这些内容只作为背景更新，不要据此执行任务，也不要改变你正在回答的问题。',
                  `读完后只回复一行「已记录第 ${first}–${last} 轮」，不要展开解释。`,
                  '',
                ].join('\n')
                const body = batch.items.map(item => `【第 ${item.turn} 轮】\n${item.body}`).join('\n\n')
                try {
                  await subagents.sendMessage(parent, childSessionId, [{ type: 'text', text: `${header}${body}` }], {
                    signal: new AbortController().signal,
                  })
                } catch (error) {
                  job.status = 'error'
                  job.error = String(error)
                  job.resumeFrom = first
                  return
                }
                job.done = index + 1
                job.deliveredLast = last
              }
              job.status = 'done'
            })()
          } catch (error) {
            send(response, 500, { ok: false, error: String(error) })
          }
        }, error => send(response, 400, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: sync delta')

    // Progress of one sync job, polled by the pane while batches are sending.
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: SYNC_STATE_PATH,
      handler: (request, response) => {
        let jobId
        try {
          jobId = new URL(request.url ?? '/', 'http://localhost').searchParams.get('job')
        } catch (_badUrl) {
          jobId = null
        }
        const job = typeof jobId === 'string' ? syncJobs.get(jobId) : undefined
        if (job === undefined) {
          send(response, 404, { ok: false, error: 'job-not-found' })
          return
        }
        send(response, 200, {
          ok: true,
          status: job.status,
          done: job.done,
          total: job.total,
          error: job.error,
          resumeFrom: job.resumeFrom,
          deliveredLast: job.deliveredLast,
        })
      },
    }), 'answer-sidebar: sync state')
  })

  // Prompt-side clarification: the settlement records stay in the parent log,
  // so the only lever is telling the parent model how to read them.
  // The parent-search tool is registered per child Agent scope, not globally:
  // main Sessions and unrelated Agents never see it. Registration happens on
  // `agent/created`, which DSH awaits before the child's first turn, so the
  // first step's tool snapshot already includes it.
  ctx.inject(['agents', 'tools', 'sessionQuery', 'sessions'], (scoped) => {
    scoped.effect(() => scoped.on('agent/created', async (payload) => {
      const agent = payload !== null && payload !== undefined ? payload.agent : undefined
      const id = agent !== null && agent !== undefined ? agent.id : undefined
      if (typeof id !== 'string') return
      if (agentScopedTool.has(agent)) return
      let isSearch = searchChildren.has(id)
      if (!isSearch) {
        // Persisted search children from an earlier process: identify them by
        // the durable catalog label instead of the in-memory set.
        const header = agent.session !== undefined && agent.session !== null ? agent.session.header : undefined
        if (header === undefined || header === null || header.origin !== 'subagent') return
        const parentId = typeof header.parentSession === 'string' ? header.parentSession : undefined
        if (parentId === undefined) return
        isSearch = await isSearchChild(scoped, parentId, id)
      }
      if (!isSearch || agentScopedTool.has(agent)) return
      try {
        agentScopedTool.set(agent, agent.ctx.tools.register(buildAnswerSearchTool(scoped)))
      } catch (_registrationFailed) {
        // The child simply answers without searching.
      }
    }), 'answer-sidebar: scoped parent-search tool registration')

    scoped.effect(() => scoped.on('agent/disposed', (payload) => {
      const agent = payload !== null && payload !== undefined ? payload.agent : undefined
      if (agent === undefined || agent === null) return
      const dispose = agentScopedTool.get(agent)
      if (dispose === undefined) return
      agentScopedTool.delete(agent)
      try { dispose() } catch (_disposeFailed) { /* agent scope is ending anyway */ }
    }), 'answer-sidebar: scoped parent-search tool cleanup')
  })

  ctx.inject(['systemPrompt'], (scoped) => {
    scoped.effect(() => scoped.systemPrompt.context({
      name: 'answer-sidebar/settlement-note',
      order: 950,
      text: SETTLEMENT_NOTE,
    }), 'answer-sidebar: settlement note')
  })

  // Host bookkeeping is not parent input. A running parent receives the notice
  // as `steer` into next-step, so the inbox listener below removes it first;
  // this pre-step hook is its race fallback. For an idle wake (a new Turn's
  // first proposed step) returning only an empty `enter` is not enough: an
  // outer prepended listener such as time-context can still append a snapshot
  // after our decision, which makes rc4 start a model request with no user
  // prompt. Reject that first step instead so every outer listener short-
  // circuits. rc4 records one zero-step `blocked` Turn, but makes no model
  // request and produces no assistant reply; the user sees no new round.
  ctx.inject(['agents'], (scoped) => {
    scoped.effect(() => scoped.on('agent/pre-step', async (payload, next) => {
      const messages = payload !== null && payload !== undefined ? payload.messages : undefined
      if (!Array.isArray(messages) || messages.length === 0) return next()
      if (!messages.some(isAnswerSettlement)) return next()
      const onlySettlements = messages.every(isAnswerSettlement)
      if (onlySettlements && payload.step === 1) return { kind: 'reject' }
      const decision = await next()
      if (decision === null || decision === undefined || decision.kind !== 'enter') return decision
      if (onlySettlements) return { kind: 'enter', messages: [] }
      return { ...decision, messages: decision.messages.filter((message) => !isAnswerSettlement(message)) }
    }, { prepend: true }), 'answer-sidebar: filter settlement notices from steps')

    // A running parent receives the notice as a `steer` into `next-step`.
    // Remove it synchronously as it enters the live inbox, before the loop can
    // claim it, so the parent follows its normal no-notice path: finish a
    // completed answer, or continue after tools. The pre-step filter above is
    // the fallback if a notice reached a claim before this listener ran.
    scoped.effect(() => scoped.on('agent/inbox/inserted', (payload) => {
      const agent = payload !== null && payload !== undefined ? payload.agent : undefined
      const message = payload !== null && payload !== undefined ? payload.message : undefined
      if (agent === undefined || agent === null || agent.status !== 'running') return
      if (!isAnswerSettlement(message)) return
      try {
        if (agent.inbox !== undefined && typeof agent.inbox.remove === 'function') agent.inbox.remove(message.id)
      } catch (_removalFailed) {
        // The pre-step filter still keeps the notice out of the next model step.
      }
    }), 'answer-sidebar: cancel settlement notices steered into a running parent')
  })
}
