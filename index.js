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
const RETITLE_PATH = '/answer-sidebar/retitle-probe'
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
 * Titles the Host derives from the first human message fall back to a raw prefix
 * whenever that message is large (a digest prompt easily exceeds
 * session-title-llm's 4096-byte input budget). Those prefixes are recognisable,
 * so a fallback title — and only a fallback title — may be replaced.
 */
const FALLBACK_TITLE = /^(【问题】|【主会话|你是一个答疑助手|解释下面这段内容|你在 Windows 上)/

/**
 * Whether a projected title is the deterministic prefix fallback rather than a
 * model summary the user may already be happy with.
 * @param title - current projected title.
 * @returns true when the title looks machine-truncated from the prompt.
 */
function looksLikeFallbackTitle(title) {
  return FALLBACK_TITLE.test(title.trim())
}

/**
 * First substantive assistant paragraph of a child Session: the material the
 * title should describe, so quote, digest and full-inherit children are named
 * the same way instead of after their (possibly huge) prompt.
 * @param events - child Session events in seq order.
 * @returns the text, or undefined when the child has not answered yet.
 */
function messageText(event) {
  const data = event?.data
  const content = data?.message?.content ?? data?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(block => (block !== null && typeof block?.text === 'string' ? block.text : '')).join('')
}

function firstAnswerText(events) {
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const text = messageText(event).trim()
    if (text.length >= 10 && !text.startsWith('This is an automatically generated checkpoint')) return text
  }
  return undefined
}

/**
 * Parent Session named by a child's header record. The snapshot does not
 * guarantee the header is first, so every record is inspected.
 * @param events - Session events in seq order.
 * @returns the parent id, or undefined for a main Session.
 */
function parentSessionOf(events) {
  for (const event of events) {
    const parent = event?.data?.parentSession ?? event?.parentSession
    if (typeof parent === 'string' && parent !== '') return parent
  }
  return undefined
}

/**
 * Latest projected title of a Session.
 * @param events - Session events in seq order.
 * @returns the title, or undefined before the Host projects one.
 */
function projectedTitle(events) {
  let title
  for (const event of events) {
    if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
  }
  return title
}

const TITLE_SYSTEM = [
  '你是一个会话标题生成器。根据给定的答疑内容生成标题。',
  '要求：不超过 20 个汉字（可含少量英文/数字），概括主题而不是复述提问方式；',
  '只输出标题本身，不要引号、句号、书名号、解释或前缀。',
].join('\n')

/**
 * Replace a fallback title with a summary of the child own answer.
 * @param ctx - Host context with sessionQuery, llm and sessionController.
 * @param childSessionId - the answer child.
 * @param selection - parent model route, provider and model ids.
 */
async function retitleFromAnswer(ctx, childSessionId, selection) {
  const query = ctx.get('sessionQuery')
  const controller = ctx.get('sessionController')
  const llm = ctx.get('llm')
  if (query === undefined || controller === undefined || llm === undefined) return
  if (typeof selection.provider !== 'string' || typeof selection.model !== 'string') return
  let events = []
  try {
    const snapshot = await query.readSession(childSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (_unreadable) {
    return
  }
  if (selection === null || selection === undefined) return
  const current = projectedTitle(events)
  if (current !== undefined && !looksLikeFallbackTitle(current)) return
  const answer = firstAnswerText(events)
  if (answer === undefined) return
  let output = ''
  try {
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: answer.slice(0, 1800) }] }],
      maxTokens: 64,
      signal: new AbortController().signal,
    })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') output += chunk.text
    }
  } catch (_failed) {
    return
  }
  const title = output.split('\n').map(line => line.trim()).find(line => line !== '') ?? ''
  const cleaned = title
    .replace(/^[「『]|[」』]$/g, '')
    .replace(/[。.！!？?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24)
  if (cleaned.length < 2) return
  try {
    await controller.rename({ sessionId: childSessionId, title: cleaned })
  } catch (_rejected) {
    // A rejected title must never break creation.
  }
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

  const mode = request.mode === 'full' ? 'full' : (request.mode === 'digest' ? 'digest' : 'quote')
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
  const fallbackLabel = mode === 'full'
    ? '答疑 · 完整继承'
    : (mode === 'digest'
      ? `答疑 · 全文摘要${digestSummarized ? '' : '（原文）'}`
      : (typeof effectiveTurn === 'number'
        ? `答疑 · 第 ${effectiveTurn} 轮`
        : (selection !== '' ? '答疑 · 选区' : '答疑')))
  const activation = await subagents.startActivation({
    provider: mode === 'full' ? 'fork' : 'spawn',
    label: typeof request.label === 'string' && request.label !== '' ? request.label : fallbackLabel,
    name: `answer-${randomUUID().slice(0, 8)}`,
    prompt: [{
      type: 'text',
      text: mode === 'digest'
        ? composeDigestPrompt(request.question, digestText, digestSummarized)
        : composePrompt(request.question, quote),
    }],
    parent,
    signal: new AbortController().signal,
    // The child's answer must never travel back into the parent's context.
    delivery: 'caller',
  })

  const childId = activation.childId
  // Holding the activation past settlement buys nothing: the Host removes its
  // own residency when the run settles (manager.ts:1102), so a later follow-up
  // always takes the restore path with the default `parent` delivery. The
  // prompt-side settlement note is what keeps the parent model from misreading
  // those records.
  activation.result.then(
    () => {
      // Titles derived from the prompt degenerate for large digests; naming the
      // child after its answer keeps every context mode consistent.
      void retitleFromAnswer(ctx, childId, parent.modelSelection).catch(() => undefined)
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
 * Diagnostic replay of retitleFromAnswer for one existing child. Reports the
 * decision step by step instead of only the silent early returns the real path
 * uses, so a stuck title can be diagnosed without creating another child.
 * @param ctx - Host context.
 * @param childSessionId - the answer child to inspect.
 * @returns per-step trace plus the generated title when reachable.
 */
async function probeRetitle(ctx, payload) {
  const childSessionId = payload.childId
  const steps = []
  const note = (step, value) => steps.push({ step, value })
  const query = ctx.get('sessionQuery')
  const controller = ctx.get('sessionController')
  const llm = ctx.get('llm')
  note('services', {
    sessionQuery: query !== undefined,
    sessionController: controller !== undefined,
    llm: llm !== undefined,
  })
  if (query === undefined || controller === undefined || llm === undefined) return { steps }
  let events = []
  try {
    const snapshot = await query.readSession(childSessionId)
    events = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.events) ? snapshot.events : []
  } catch (error) {
    note('readSession', String(error))
    return { steps }
  }
  note('events', events.length)
  const parentId = typeof payload.parentId === 'string' ? payload.parentId : undefined
  note('parent', parentId ?? null)
  note('firstEventKeys', Object.keys(events[0] ?? {}))
  const sampleEvent = events.find(event => event.type === 'assistant/message')
  note('assistantDataKeys', Object.keys(sampleEvent?.data ?? {}))
  note('answerSample', firstAnswerText(events)?.slice(0, 80) ?? null)
  const current = projectedTitle(events)
  note('currentTitle', current ?? null)
  note('isFallback', current === undefined ? null : looksLikeFallbackTitle(current))
  const answer = firstAnswerText(events)
  note('answerLength', answer === undefined ? 0 : answer.length)
  let selection
  if (parentId !== undefined) {
    try {
      const resolved = await controller.resolveAgent(parentId)
      selection = resolved?.agent?.modelSelection
      note('modelSelection', selection ?? null)
    } catch (error) {
      note('resolveAgent', String(error))
    }
  } else {
    note('modelSelection', null)
  }
  if (selection === undefined || selection === null) return { steps }
  if (answer === undefined) return { steps }
  let output = ''
  try {
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: answer.slice(0, 1800) }] }],
      maxTokens: 64,
      signal: new AbortController().signal,
    })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') output += chunk.text
    }
  } catch (error) {
    note('llm', String(error))
    return { steps }
  }
  note('raw', output)
  const title = output.split('\n').map(line => line.trim()).find(line => line !== '') ?? ''
  const cleaned = title
    .replace(/^[「『]|[」』]$/g, '')
    .replace(/[。.！!？?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24)
  note('cleaned', cleaned)
  if (cleaned.length < 2) return { steps }
  if (process.argv.includes('--rename')) {
    try {
      const renamed = await controller.rename({ sessionId: childSessionId, title: cleaned })
      note('renamed', renamed)
    } catch (error) {
      note('renameError', String(error))
    }
  }
  return { steps }
}

/**
 * Register the creation route next to the web carrier.
 * @param ctx - Host context of this plugin row.
 */
export function apply(ctx) {
  ctx.inject(['webServer', 'agents', 'subagents'], (scoped) => {
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: RETITLE_PATH,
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
            const result = await probeRetitle(scoped, payload)
            send(response, 200, { ok: true, ...result })
          } catch (error) {
            send(response, 500, { ok: false, error: String(error) })
          }
        }, error => send(response, 400, { ok: false, error: String(error) }))
      },
    }), 'answer-sidebar: retitle probe')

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
            send(response, 500, { ok: false, error: String(error) })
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
  ctx.inject(['systemPrompt'], (scoped) => {
    scoped.effect(() => scoped.systemPrompt.context({
      name: 'answer-sidebar/settlement-note',
      order: 950,
      text: SETTLEMENT_NOTE,
    }), 'answer-sidebar: settlement note')
  })

  // Hard stop for the wake itself: a step whose only input is one of our
  // settlement notices is rejected before any model request, exactly like the
  // archived-session gate does for late deliveries.
  ctx.inject(['agents'], (scoped) => {
    scoped.effect(() => scoped.on('agent/pre-step', (payload, next) => {
      const messages = payload !== null && payload !== undefined ? payload.messages : undefined
      if (Array.isArray(messages) && messages.length > 0 && messages.every(isAnswerSettlement)) {
        return Promise.resolve({ kind: 'reject' })
      }
      return next()
    }), 'answer-sidebar: skip settlement-only steps')
  })
}
