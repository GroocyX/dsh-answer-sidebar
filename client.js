/**
 * Client half of dsh-answer-sidebar — fourth slice.
 *
 * Fixes from the first real test:
 *   - the capsule is only a shortcut into the manager: it never jumps to an
 *     existing child and never blocks a second child for the same Turn;
 *   - the mid-Turn fork boundary is gone. A cut at `turn/start` left an open
 *     Turn in the child, which the Host resumed as pending work. The two modes
 *     are now safe: full fork at the latest completed boundary, or a blank
 *     child with no inherited history at all.
 *
 * Pending (needs the Host half): 压缩, quoted-Turn context, hiding the child
 * from the workspace list, embedded sidebar conversation.
 */
window.__ModuleLoader__.load({
  id: 'dsh-answer-sidebar',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // This build ships no `@deepseek-ai/dsh-client-ui-primitives`, so the
    // official Tooltip is optional: use it when a future release provides it,
    // otherwise fall back to the CSS tooltip below.
    let PrimitivesTooltip = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      if (primitives !== null && primitives !== undefined && typeof primitives.Tooltip === 'function') {
        PrimitivesTooltip = primitives.Tooltip
      }
    } catch (_primitivesAbsent) {
      PrimitivesTooltip = null
    }

    const TAB_ID = 'dsh-answer-sidebar'
    const TAB_KIND = 'answersidebar'
    const STORE_KEY = 'dsh-answer-sidebar:v4'
    const TURNS_KEY = 'dsh-answer-sidebar:turns:v1'
    // Last known parent Turn per Session: lets the first paint show 同步 and
    // 最新 N 轮 immediately instead of waiting for /progress to answer.
    const PARENT_KEY = 'dsh-answer-sidebar:parentturn:v1'
    // Last known set of children that really exist: without it the first paint
    // let deleted catalog entries through until /progress answered.
    const CHILDREN_KEY = 'dsh-answer-sidebar:children:v1'
    let childSets = (() => {
      try {
        const raw = window.localStorage.getItem(CHILDREN_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch (_unreadable) {
        return {}
      }
    })()

    // Entries are { ids, at }: a stale set is ignored so deletions cannot be
    // "revived" by a cache written before they happened.
    const CHILD_SET_TTL = 24 * 60 * 60 * 1000

    function cachedChildren(parentId) {
      const value = childSets[parentId]
      if (value === null || typeof value !== 'object') return undefined
      if (!Array.isArray(value.ids)) return undefined
      if (typeof value.at !== 'number' || Date.now() - value.at > CHILD_SET_TTL) return undefined
      return value.ids.filter(id => typeof id === 'string')
    }

    function rememberChildren(parentId, ids) {
      if (!Array.isArray(ids)) return
      childSets = { ...childSets, [parentId]: { ids: ids.filter(id => typeof id === 'string'), at: Date.now() } }
      try {
        window.localStorage.setItem(CHILDREN_KEY, JSON.stringify(childSets))
      } catch (_unwritable) {
        // Only costs the instant first paint.
      }
    }
    let parentTurns = (() => {
      try {
        const raw = window.localStorage.getItem(PARENT_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch (_unreadable) {
        return {}
      }
    })()

    function cachedParentTurn(parentId) {
      const value = parentTurns[parentId]
      return typeof value === 'number' ? value : undefined
    }

    function rememberParentTurn(parentId, turn) {
      if (typeof turn !== 'number') return
      if (parentTurns[parentId] === turn) return
      parentTurns = { ...parentTurns, [parentId]: turn }
      try {
        window.localStorage.setItem(PARENT_KEY, JSON.stringify(parentTurns))
      } catch (_unwritable) {
        // Only costs the instant first paint.
      }
    }
    const SORT_KEY = 'dsh-answer-sidebar:sort:v1'
    const SORT_OPTIONS = [
      { id: 'default', label: '默认' },
      { id: 'recent', label: '最新消息' },
      { id: 'top', label: '最新轮数' },
      { id: 'start', label: '最早轮数' },
      { id: 'kind', label: '上下文类型' },
    ]
    // Tie-break chain in the user's stated priority order; the active key is
    // skipped so it is never compared against itself.
    const SORT_CHAIN = ['recent', 'top', 'start', 'kind']
    const SORT_LABEL = Object.fromEntries(SORT_OPTIONS.map(option => [option.id, option.label]))
    const SOURCE = 'answerSidebar'

    // childId -> { x, y, full }: the child carries parent Turns x..y inclusive.
    // x is set once at creation (quoted Turn, or 1 for full inheritance) and is
    // only reset by a full re-sync; y advances after every successful sync.
    // Older shapes (number, {t}, {ranges}) are normalized on read.
    let turns = (() => {
      try {
        const raw = window.localStorage.getItem(TURNS_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch (_unreadable) {
        return {}
      }
    })()

    function persistTurns() {
      try {
        window.localStorage.setItem(TURNS_KEY, JSON.stringify(turns))
      } catch (_unwritable) {
        // A blocked localStorage only costs the badge.
      }
    }

    function normalizeEntry(value) {
      if (typeof value === 'number') return { x: value, y: value, full: false }
      if (value === null || typeof value !== 'object') return undefined
      if (typeof value.x === 'number' && typeof value.y === 'number') {
        const digest = value.digest === true
        const mode = typeof value.mode === 'string' ? value.mode : undefined
        return { x: digest ? 1 : value.x, y: value.y, full: value.full === true, digest, mode }
      }
      if (Array.isArray(value.ranges)) {
        let x
        let y
        for (const pair of value.ranges) {
          if (!Array.isArray(pair)) continue
          if (typeof pair[0] === 'number' && (x === undefined || pair[0] < x)) x = pair[0]
          if (typeof pair[1] === 'number' && (y === undefined || pair[1] > y)) y = pair[1]
        }
        if (typeof x === 'number' && typeof y === 'number') return { x, y, full: value.full === true }
      }
      if (typeof value.t === 'number') {
        return { x: value.full === true ? 1 : value.t, y: value.t, full: value.full === true }
      }
      return undefined
    }

    /** Record the span a freshly created child carries. */
    function rememberTurn(childId, turn, full, digest, mode) {
      if (typeof turn !== 'number' || !Number.isFinite(turn)) return
      // Both full inheritance and the digest cover the WHOLE history, so their
      // span starts at Turn 1; only a quoted child is pinned to one Turn.
      const fromStart = full === true || digest === true
      turns = {
        ...turns,
        [childId]: {
          x: fromStart ? 1 : turn,
          y: turn,
          full: full === true,
          digest: digest === true,
          mode: typeof mode === 'string' ? mode : undefined,
        },
      }
      persistTurns()
    }

    /** Advance y after a sync; a full re-sync also resets x to 1. */
    function advanceSpan(childId, last, resetX) {
      if (typeof last !== 'number' || !Number.isFinite(last)) return
      const base = normalizeEntry(turns[childId])
      const previousX = base === undefined ? last : base.x
      const previousY = base === undefined ? last : base.y
      turns = {
        ...turns,
        [childId]: {
          x: resetX === true ? 1 : Math.min(previousX, last),
          y: Math.max(previousY, last),
          full: base !== undefined && base.full,
          digest: base !== undefined && base.digest === true,
          mode: base !== undefined ? base.mode : undefined,
        },
      }
      persistTurns()
    }

    function turnOf(childId) {
      return normalizeEntry(turns[childId])
    }

    /** "42 ~ 87" / "87" — the user-facing shape of a span. */
    function spanLabel(entry) {
      if (entry === undefined) return ''
      return entry.x === entry.y ? `${entry.x}` : `${entry.x} ~ ${entry.y}`
    }

    /** Whether this child was created by id in our own store (used to filter). */
    function isOwnChild(childId) {
      return turns[childId] !== undefined
    }

    /**
     * Seed x/y for children we have no local record of (legacy installs) from a
     * one-off Host measurement. Never overwrites an existing record.
     */
    function seedCoverage(coverage) {
      if (coverage === null || typeof coverage !== 'object') return
      let changed = false
      for (const [childId, ranges] of Object.entries(coverage)) {
        if (turns[childId] !== undefined) continue
        if (!Array.isArray(ranges) || ranges.length === 0) continue
        let x
        let y
        for (const pair of ranges) {
          if (!Array.isArray(pair)) continue
          if (typeof pair[0] === 'number' && (x === undefined || pair[0] < x)) x = pair[0]
          if (typeof pair[1] === 'number' && (y === undefined || pair[1] > y)) y = pair[1]
        }
        if (typeof x !== 'number' || typeof y !== 'number') continue
        turns = { ...turns, [childId]: { x, y, full: false } }
        changed = true
      }
      if (changed) persistTurns()
    }

    // A composer with nothing selected: quote the newest answered Turn.
    const EMPTY_DRAFT = { turn: null, mode: 'quote', text: '', quote: '', at: 0 }

    const MODES = [
      { id: 'quote', label: '引用本轮', hint: '带上这一轮的问答作为引用，子会话只作答' },
      { id: 'digest', label: '摘要', hint: '由主会话的模型把已有对话压缩成要点后交给子会话（省上下文，细节会损失）' },
      { id: 'full', label: '完整继承', hint: '继承主会话全部历史（子会话容易当成继续做任务）' },
      { id: 'search', label: '自动搜索', hint: '只带上最后一轮；子会话判断信息不足时，用关键词回主会话检索相关段落' },
    ]

    // ------------------------------------------------------------------ store
    // { [parentId]: { children: [{ id, at, turn?, mode }], draft: { turn, mode, text } | null } }
    let state = load()
    const subscribers = new Set()

    function load() {
      try {
        const raw = window.localStorage.getItem(STORE_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch (_unreadable) {
        return {}
      }
    }

    function persist() {
      try {
        window.localStorage.setItem(STORE_KEY, JSON.stringify(state))
      } catch (_unwritable) {
        // Blocked localStorage must not break the panel.
      }
    }

    function emit() {
      persist()
      for (const listener of [...subscribers]) {
        try {
          listener()
        } catch (_listenerFailed) {
          // One broken subscriber must not stop the others.
        }
      }
    }

    const EMPTY = { children: [], draft: null }

    function bucket(parentId) {
      const value = state[parentId]
      if (value === null || typeof value !== 'object') return EMPTY
      return {
        children: Array.isArray(value.children) ? value.children : [],
        draft: value.draft !== null && typeof value.draft === 'object' ? value.draft : null,
      }
    }

    function writeBucket(parentId, next) {
      state = { ...state, [parentId]: next }
      emit()
    }

    function rememberChild(parentId, entry) {
      const current = bucket(parentId)
      const rest = current.children.filter(item => item.id !== entry.id)
      writeBucket(parentId, { children: [entry, ...rest], draft: null })
    }

    function forgetChild(parentId, childId) {
      const current = bucket(parentId)
      writeBucket(parentId, { children: current.children.filter(entry => entry.id !== childId), draft: current.draft })
    }

    function setDraft(parentId, draft) {
      const current = bucket(parentId)
      writeBucket(parentId, { children: current.children, draft })
    }

    function useBucket(parentId) {
      const [, setRevision] = useState(0)
      useEffect(() => {
        const listener = () => setRevision(value => value + 1)
        subscribers.add(listener)
        return () => { subscribers.delete(listener) }
      }, [])
      return bucket(parentId)
    }

    // -------------------------------------------------------------------- api
    let api = null

    function relativeTime(at) {
      if (typeof at !== 'number' || !(at > 0)) return ''
      const minutes = Math.floor(Math.max(0, Date.now() - at) / 60000)
      if (minutes < 1) return '刚刚'
      if (minutes < 60) return `${minutes} 分钟前`
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return `${hours} 小时前`
      return `${Math.floor(hours / 24)} 天前`
    }

    function childLabel(entry, summary) {
      if (summary !== undefined && typeof summary.title === 'string' && summary.title.trim() !== '') {
        return summary.title.trim()
      }
      return typeof entry.turn === 'number' ? `第 ${entry.turn} 轮答疑` : '答疑子会话'
    }

    function errorText(failure) {
      if (failure !== null && typeof failure === 'object' && typeof failure.message === 'string') return failure.message
      return '操作失败'
    }

    // ------------------------------------------------------------- components
    // Buttons follow the host recipe: theme tokens for colour/border, plus a
    // color-mix() wash for hover/active so both themes read native.
    const BTN = 'dsh-answer-btn'
    const BTN_QUIET = 'dsh-answer-btn dsh-answer-btn-quiet'
    const BTN_PRIMARY = 'dsh-answer-btn dsh-answer-btn-primary'
    const BTN_WARN = 'dsh-answer-btn dsh-answer-btn-warn'
    const BTN_DANGER = 'dsh-answer-btn dsh-answer-btn-danger'
    const ANSWER_CSS = [
      '.dsh-answer-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;',
      'height:26px;padding:0 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);',
      'background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);',
      'color:var(--dsw-alias-label-primary);font-size:12px;line-height:1;',
      'cursor:pointer;transition:background-color .12s ease,border-color .12s ease,color .12s ease}',
      '.dsh-answer-btn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent);',
      'border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}',
      '.dsh-answer-btn:active{background:color-mix(in srgb,var(--dsw-alias-label-primary) 15%,transparent)}',
      '.dsh-answer-btn:focus-visible{outline:2px solid var(--dsw-static-blue-500);outline-offset:1px}',
      '.dsh-answer-btn-quiet{border-color:transparent}',
      '.dsh-answer-btn-quiet:hover{border-color:var(--dsw-alias-border-l1)}',
      '.dsh-answer-chip-on{background:color-mix(in srgb,var(--dsw-static-blue-500) 18%,transparent);',
      'border-color:color-mix(in srgb,var(--dsw-static-blue-500) 55%,transparent);',
      'color:var(--dsw-alias-label-primary)}',
      '.dsh-answer-input{width:100%;box-sizing:border-box;resize:vertical;font-size:15px;',
      'padding:10px 12px;border:0;border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-specific-input-major);color:var(--dsw-alias-label-primary);',
      'font-family:inherit;box-shadow:var(--dsw-elevation-soft);',
      'transition:box-shadow .12s ease}',
      '.dsh-answer-input:focus-visible{outline:2px solid var(--dsw-static-blue-500);outline-offset:1px}',
      '.dsh-answer-running{display:inline-flex;align-items:center;color:var(--dsw-alias-label-secondary);',
      'white-space:nowrap}',
      '.dsh-answer-spin{display:block;animation:dsh-answer-spin 1s linear infinite}',
      '@keyframes dsh-answer-spin{to{transform:rotate(360deg)}}',
      '@media (prefers-reduced-motion: reduce){.dsh-answer-spin{animation:none}}',
      '.dsh-answer-quote{padding:8px 10px;border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-alias-interactive-bg-hover);font-size:12px;line-height:1.5;',
      'max-height:58px;overflow:hidden;opacity:.85}',
      '.dsh-answer-btn-primary{color:var(--dsw-static-blue-500);',
      'border-color:color-mix(in srgb,var(--dsw-static-blue-500) 45%,transparent);',
      'background:color-mix(in srgb,var(--dsw-static-blue-500) 12%,transparent)}',
      '.dsh-answer-btn-primary:hover{background:color-mix(in srgb,var(--dsw-static-blue-500) 20%,transparent)}',
      '.dsh-answer-btn-warn{color:var(--dsw-alias-state-warn-primary);',
      'border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);',
      'background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent)}',
      '.dsh-answer-btn-warn:hover{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent)}',
      '.dsh-answer-btn-danger{color:var(--dsw-alias-state-error-primary);',
      'border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,transparent);',
      'background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}',
      '.dsh-answer-btn-danger:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent);',
      'border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent)}',
      '.dsh-answer-subnote{padding:6px 12px;font-size:12px;line-height:1.6;',
      'color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1)}',
    ].join('')
    const rowStyle = {
      display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px',
      fontSize: '14px',
    }
    const rowWrapStyle = { borderBottom: '1px solid var(--dsw-alias-border-l1)' }
    const rowTopStyle = {
      display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 10px 6px', fontSize: '15px',
    }
    const rowBottomStyle = {
      display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '2px 10px 10px',
    }
    const chipStyle = {
      display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '0 10px', height: '26px',
      borderRadius: '999px', boxSizing: 'border-box',
      // `--dsw-alias-brand-primary` is a NEUTRAL in this theme (near-black in
      // light, near-white in dark), so the blue must come from the static blue
      // scale; mixing 15% keeps it readable in both themes.
      background: 'color-mix(in srgb,var(--dsw-static-blue-500) 15%,transparent)',
      color: 'var(--dsw-alias-label-primary)', fontSize: '13px',
    }

    /**
     * Entry in the finalized-assistant action row (beside copy / feedback).
     * The slot carries only `messageId`, so the Turn comes from the action
     * row's `[data-turn-tail]` ancestor — the same lookup dsh-share uses.
     */
    /**
     * Selection entry: a small "答疑" chip next to the selected text inside the
     * transcript. It only opens a draft, and the selection becomes the quote.
     */
    function SelectionEntry() {
      const [chip, setChip] = useState(null)

      useEffect(() => {
        const compute = () => {
          const selection = window.getSelection()
          if (selection === null || selection === undefined || selection.rangeCount === 0 || selection.isCollapsed) {
            setChip(null)
            return
          }
          const text = selection.toString().trim()
          if (text === '' || text.length > 1200) {
            setChip(null)
            return
          }
          const range = selection.getRangeAt(0)
          const node = range.commonAncestorContainer
          const element = node === null || node === undefined
            ? null
            : (node.nodeType === 1 ? node : node.parentElement)
          // `data-turn-tail` sits on the action-row root, NOT around message
          // bodies; the transcript flow is the container that actually wraps
          // the text. Composer and our own surfaces stay excluded.
          const inTranscript = element !== null && element !== undefined
            && element.closest('[data-chat-flow], [data-conversation-scroll]') !== null
          // Every chat node wrapper carries its Turn number; use it instead of
          // guessing from the text later on the Host.
          const turnHost = element !== null && element !== undefined ? element.closest('[data-chat-turn]') : null
          const turnAttr = turnHost !== null ? turnHost.getAttribute('data-chat-turn') : null
          const turnNumber = turnAttr !== null && /^\d+$/.test(turnAttr) ? Number(turnAttr) : undefined
          const inExcluded = element !== null && element !== undefined
            && element.closest('[data-composer-card], [data-composer-input], [data-lexical-editor]') !== null
          if (!inTranscript || inExcluded) {
            setChip(null)
            return
          }
          // Same anchor rule as the official quote chip: centre on the first
          // visible client rect, prefer above it, flip below when there is no
          // room (chat/text-interaction.ts:120-149).
          const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
          const anchor = rects.length > 0 ? rects[0] : range.getBoundingClientRect()
          if (anchor.width === 0 && anchor.height === 0) {
            setChip(null)
            return
          }
          const above = anchor.top > 44
          // The official quote chip is drawn by dsh-message-quotes into the
          // host's `[data-text-interaction-surface]` container (ChatView.tsx),
          // anchored at the same centre — place ours beside it instead of on
          // top of it. Wait for that surface to mount, then measure it.
          const attempt = (tries) => {
            const surface = document.querySelector('[data-text-interaction-surface]')
            if (surface !== null && surface !== undefined) {
              const surfaceStyle = window.getComputedStyle(surface)
              const surfaceRect = surface.getBoundingClientRect()
              const visible = surfaceStyle.visibility !== 'hidden'
                && surfaceStyle.display !== 'none'
                && surfaceRect.width > 0 && surfaceRect.height > 0
              if (visible) {
                const rightX = surfaceRect.right + 6
                const fitsRight = rightX + 72 < window.innerWidth - 8
                // Copy the official pill's own class name: identical CSS rules
                // beat approximated values (its radius is a pill, and computed
                // style alone cannot reproduce that when heights differ).
                let peerClassName = ''
                const peer = surface.querySelector('button')
                if (peer !== null && peer !== undefined && typeof peer.className === 'string') {
                  peerClassName = peer.className
                }
                // DSH 0.3.0 splits the pill: a rounded container (the bar) wraps
                // square transparent action buttons. Copying only the button's
                // class left a bare label with a rectangular hover fill.
                let barClassName = ''
                const peerBar = peer !== null && peer !== undefined ? peer.parentElement : null
                if (peerBar !== null && peerBar !== undefined
                  && typeof peerBar.className === 'string'
                  && typeof peerBar.hasAttribute === 'function'
                  && peerBar.hasAttribute('data-selection-action-bar')) {
                  barClassName = peerBar.className
                }
                setChip({
                  x: fitsRight ? rightX : surfaceRect.left - 6,
                  y: surfaceRect.top,
                  place: fitsRight ? 'right' : 'left',
                  peerClassName,
                  barClassName,
                  text,
                  turn: turnNumber,
                })
                return
              }
            }
            if (tries > 0) {
              window.setTimeout(() => attempt(tries - 1), 30)
              return
            }
            setChip({
              x: anchor.left + anchor.width / 2,
              y: above ? anchor.top - 40 : anchor.bottom + 8,
              place: above ? 'above' : 'below',
              peerClassName: '',
              barClassName: '',
              text,
              turn: turnNumber,
            })
          }
          attempt(4)
        }
        // Show only after the gesture settles, matching the official quote chip's
        // timing; during a drag-selection `selectionchange` fires continuously.
        const show = () => { window.setTimeout(compute, 0) }
        const hide = () => setChip(null)
        const hideUnlessOurs = (event) => {
          const target = event !== null && event !== undefined ? event.target : undefined
          if (target !== null && target !== undefined && typeof target.closest === 'function'
            && target.closest('[data-answer-chip]') !== null) return
          hide()
        }
        const onSelectionChange = () => {
          const selection = window.getSelection()
          if (selection === null || selection === undefined || selection.isCollapsed) hide()
        }
        document.addEventListener('pointerup', show, true)
        document.addEventListener('keyup', show)
        document.addEventListener('pointerdown', hideUnlessOurs, true)
        document.addEventListener('selectionchange', onSelectionChange)
        document.addEventListener('scroll', hide, true)
        return () => {
          document.removeEventListener('pointerup', show, true)
          document.removeEventListener('keyup', show)
          document.removeEventListener('pointerdown', hideUnlessOurs, true)
          document.removeEventListener('selectionchange', onSelectionChange)
          document.removeEventListener('scroll', hide, true)
        }
      }, [])

      if (chip === null) return null
      const chipParent = api === null ? undefined : api.activeSession()
      if (chipParent !== undefined && api !== null && api.isChildSession(chipParent)) return null
      const transforms = {
        right: 'none',
        left: 'translateX(-100%)',
        above: 'translate(-50%, -100%)',
        below: 'translateX(-50%)',
      }
      const chipButton = h('button', {
        type: 'button',
        // Keep the selection alive through the click.
        onMouseDown: event => event.preventDefault(),
        onClick: () => {
          const parentId = api === null ? undefined : api.activeSession()
          if (parentId !== undefined && api !== null) {
            // Pre-fill so sending immediately asks for an explanation; the quote
            // stays empty because the selection already travels in the question.
            api.openDraft(parentId, chip.turn, '', `解释下面这段内容，先给结论，再解释关键概念：\n${chip.text}`, chip.text)
          }
          const selection = window.getSelection()
          if (selection !== null && selection !== undefined) selection.removeAllRanges()
          setChip(null)
        },
        // Geometry and tokens copied from dsh-message-quotes' action pill
        // (QuoteSelection.module.css). When the official pill is on screen we
        // borrow its live class names instead, so the shape is byte-identical.
        className: typeof chip.peerClassName === 'string' && chip.peerClassName !== ''
          ? chip.peerClassName
          : undefined,
        style: typeof chip.peerClassName === 'string' && chip.peerClassName !== ''
          ? { cursor: 'pointer', whiteSpace: 'nowrap' }
          : {
            padding: '5px 10px',
            border: 'none',
            borderRadius: '999px',
            background: 'var(--dsw-alias-button-floating-fill, #ffffff)',
            boxShadow: 'var(--dsw-elevation-panel, 0 2px 8px rgba(0,0,0,0.18))',
            color: 'var(--dsw-alias-label-primary, inherit)',
            font: 'var(--dsw-font-xs-13, 13px/20px)',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
      }, '答疑')
      const hasBar = typeof chip.barClassName === 'string' && chip.barClassName !== ''
      return h('div', {
        'data-answer-chip': '',
        style: {
          position: 'fixed', left: `${chip.x}px`, top: `${chip.y}px`,
          transform: transforms[chip.place] !== undefined ? transforms[chip.place] : 'none',
          zIndex: 80,
          // shell.overlay is click-through by default; occupants opt back in.
          pointerEvents: 'auto',
        },
      }, hasBar ? h('div', { className: chip.barClassName }, chipButton) : chipButton)
    }

    /**
     * Views override for the embedded factory: the fixed chat view, rewritten
     * here because ui-subagent does not export its runtime component.
     */
    function EmbeddedView(props) {
      return h(React.Fragment, null, props.renderSlot('conversation.session', { view: 'chat' }))
    }

    /**
     * Body of our own `answer-sidebar.conversation` slot: renders the child
     * Session's real conversation inside the panel. renderFactorySlot is
     * injected automatically; SessionProvider sits in the parent tab body.
     */
    function ConversationHost({ renderFactorySlot }) {
      return renderFactorySlot('conversation.content', {
        variant: 'embedded',
        phase: 'active',
        hero: false,
        onWorkspaceSelected: (workspaceId, adopt) => {
          if (api === null) return Promise.resolve()
          return api.openWorkspace(workspaceId, adopt)
        },
      }, { slots: { views: EmbeddedView } })
    }

    function AnswerAction({ sessionId }) {
      const buttonRef = useRef(null)
      const [peerClassName, setPeerClassName] = useState('')

      // Borrow a sibling action button's OWN class instead of copying a few
      // computed values: the row styles are hashed CSS modules, so reusing the
      // live class is the only complete reuse of the official look.
      useEffect(() => {
        const button = buttonRef.current
        if (button === null || button === undefined) return
        const row = button.parentElement
        if (row === null || row === undefined) return
        const peer = [...row.querySelectorAll('button')].find(candidate => candidate !== button)
        if (peer === undefined) return
        if (typeof peer.className === 'string' && peer.className !== '') setPeerClassName(peer.className)
      }, [])

      const onClick = useCallback((event) => {
        const turnValue = event.currentTarget.closest('[data-turn-tail]')?.dataset.turnTail
        const turn = Number(turnValue)
        if (turnValue === undefined || !Number.isFinite(turn)) return
        if (event.detail > 0) event.currentTarget.blur()
        if (api !== null) api.openDraft(sessionId, turn)
      }, [sessionId])

      // A child conversation offers no nesting: the panel would list children
      // of a child and every span/round number would be meaningless.
      if (api !== null && api.isChildSession(sessionId)) return null
      const useOfficialTip = PrimitivesTooltip !== null
      const tipText = '答疑：就这一轮开独立子会话'
      const borrowed = peerClassName !== ''
      const className = borrowed
        ? (useOfficialTip ? peerClassName : `${peerClassName} dsh-answer-tip`)
        : (useOfficialTip ? 'dsh-answer-fallback' : 'dsh-answer-fallback dsh-answer-tip')
      const button = h('button', {
        ref: buttonRef,
        type: 'button',
        className,
        'data-tip': tipText,
        'aria-label': '答疑',
        style: borrowed ? { cursor: 'pointer' } : undefined,
        onClick,
      }, h('svg', { width: 18, height: 18, viewBox: '0 0 18 18', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 9, cy: 9, r: 7.1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M6.95 6.9a2.1 2.1 0 1 1 2.92 1.95c-.55.25-.86.66-.86 1.25v.32',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }),
        h('circle', { cx: 9, cy: 12.9, r: 0.85, fill: 'currentColor' })))
      return h(React.Fragment, null,
        h('style', null, [
          // Fallback only: used when no sibling button could be found.
          '.dsh-answer-fallback{display:inline-flex;align-items:center;justify-content:center;',
          'width:26px;height:26px;padding:0;border:0;background:transparent;',
          'color:rgba(154,154,154,1);cursor:pointer;border-radius:6px;',
          'transition:background-color .15s ease}',
          '.dsh-answer-fallback:hover{background:rgba(127,127,127,.16)}',
          '.dsh-answer-fallback:focus-visible{outline:2px solid rgba(63,126,247,.6);outline-offset:1px}',
          '.dsh-answer-tip{position:relative}',
          '.dsh-answer-tip::after{content:attr(data-tip);position:absolute;left:50%;',
          'top:calc(100% + 6px);transform:translateX(-50%);background:rgba(28,28,30,.96);',
          'color:#fff;font-size:13px;line-height:1.25;padding:5px 9px;border-radius:6px;',
          'white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .12s ease;z-index:60}',
          '.dsh-answer-tip:hover::after{opacity:1}',
        ].join('')),
        useOfficialTip
          ? h(PrimitivesTooltip, { label: tipText, side: 'bottom' }, button)
          : button)
    }

    /** Per-Turn shortcut into the manager. It never creates and never jumps. */
    function TurnEntry({ sessionId, turn }) {
      const turnNumber = turn !== null && typeof turn === 'object' && typeof turn.turn === 'number' ? turn.turn : undefined
      const start = useCallback(() => {
        if (api === null) return
        api.openDraft(sessionId, turnNumber)
      }, [sessionId, turnNumber])
      return h('button', {
        type: 'button', className: BTN,
        title: '打开答疑子会话管理（可继续开新的）',
        onClick: start,
      }, '答疑')
    }

    /** Static title: the child count lives in the panel, not in the tab chrome. */
    function TabTitle() {
      return h('span', null, '答疑')
    }

    /** Draft editor: the Turn label is a note, never a uniqueness key. */
    function DraftEditor({ sessionId, draft, cwd, onSent, latestTurn }) {
      const [text, setText] = useState(draft.text !== undefined ? draft.text : '')
      const [mode, setMode] = useState(draft.mode !== undefined ? draft.mode : 'quote')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [turnsOpen, setTurnsOpen] = useState(false)
      const [turnList, setTurnList] = useState(undefined)

      // A fresh draft (selection chip, action-row button) resets the local state:
      // without this the permanent editor kept the previous mode and ignored the
      // quote it was just handed.
      useEffect(() => {
        setMode(draft.mode !== undefined && draft.mode !== null ? draft.mode : 'quote')
        if (typeof draft.text === 'string' && draft.text !== '') setText(draft.text)
      }, [draft.at])

      useEffect(() => {
        if (api === null) return undefined
        let cancelled = false
        api.turns(sessionId).then((list) => {
          if (!cancelled) setTurnList(list)
        }, () => undefined)
        return () => { cancelled = true }
      }, [sessionId])

      const send = useCallback(() => {
        const question = text.trim()
        if (busy || api === null) return
        if (question === '') { setError('先写下要问的问题'); return }
        setBusy(true)
        setError(null)
        api.startChild(sessionId, {
            turn: draft.turn,
            mode,
            question,
            cwd,
            quote: draft.quote,
            selection: draft.selection,
          })
          .then((childId) => {
            setBusy(false)
            setText('')
            onSent(childId)
          })
          .catch((failure) => { setBusy(false); setError(errorText(failure)) })
      }, [busy, sessionId, draft.turn, draft.quote, mode, text, cwd, onSent])

      const onKeyDown = useCallback((event) => {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
      }, [send])

      return h('div', { style: { borderBottom: '1px solid var(--dsw-alias-border-l1)', padding: '10px 12px' } },

        h('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            title: '选择要引用的轮次',
            className: mode === 'quote' ? BTN + ' dsh-answer-chip-on' : BTN,
            onClick: () => { setMode('quote'); setTurnsOpen(open => !open) },
          }, `引用${typeof draft.turn === 'number' ? `第 ${draft.turn} 轮` : '最近一轮'} ${turnsOpen ? '▴' : '▾'}`),
          h('button', {
            type: 'button',
            title: '全文摘要：由主会话的模型把全部历史压缩成要点后交给子会话（省上下文，细节会损失）',
            className: mode === 'digest' ? BTN + ' dsh-answer-chip-on' : BTN,
            onClick: () => { setMode('digest'); setTurnsOpen(false) },
          }, '全文摘要'),
          h('button', {
            type: 'button',
            title: '继承主会话全部历史（子会话容易当成继续做任务）',
            className: mode === 'full' ? BTN + ' dsh-answer-chip-on' : BTN,
            onClick: () => { setMode('full'); setTurnsOpen(false) },
          }, '完整继承'),
          h('button', {
            type: 'button',
            title: '自动搜索：只带最后一轮，信息不足时子会话用关键词回主会话检索相关段落',
            className: mode === 'search' ? BTN + ' dsh-answer-chip-on' : BTN,
            onClick: () => { setMode('search'); setTurnsOpen(false) },
          }, '自动搜索')),
        turnsOpen && mode === 'quote'
          ? h('div', {
            style: {
              maxHeight: '240px', overflowY: 'auto', marginBottom: '8px',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px',
            },
          },
          turnList === undefined
            ? h('div', { style: { padding: '8px 10px', fontSize: '13px', opacity: 0.6 } }, '读取轮次中…')
            : (turnList.length === 0
              ? h('div', { style: { padding: '8px 10px', fontSize: '13px', opacity: 0.6 } }, '没有可引用的轮次')
              : turnList.slice().reverse().map(item => h('button', {
                key: item.turn,
                type: 'button',
                title: '引用这一轮',
                onClick: () => {
                  if (api !== null) api.setDraftTurn(sessionId, item.turn)
                  setTurnsOpen(false)
                },
                style: {
                  display: 'block', width: '100%', boxSizing: 'border-box', textAlign: 'left',
                  padding: '6px 10px', background: 'transparent', border: 'none',
                  borderBottom: '1px solid var(--dsw-alias-border-l1)',
                  color: 'inherit', fontFamily: 'inherit', fontSize: '13px',
                  lineHeight: 1.5, cursor: 'pointer',
                },
              },
              h('div', { style: { fontWeight: 600 } }, `第 ${item.turn} 轮`),
              h('div', { style: { opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `用户：${item.user}`),
              h('div', { style: { opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `助手：${item.assistant}`)))))
          : null,
        typeof draft.quote === 'string' && draft.quote !== ''
          ? h('div', { className: 'dsh-answer-quote', style: { marginBottom: '8px' } },
            `引用：${draft.quote.slice(0, 110)}${draft.quote.length > 110 ? '…' : ''}`)
          : null,
        h('textarea', {
          value: text,
          onChange: event => setText(event.target.value),
          onKeyDown,
          rows: 3,
          placeholder: '要问什么？（Enter 发送，Shift+Enter 换行）',
          className: 'dsh-answer-input',
        }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' } },
          typeof latestTurn === 'number'
            ? h('span', {
              style: {
                ...chipStyle,
                background: 'color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)',
                color: 'var(--dsw-alias-label-secondary)',
              },
              title: '主会话最新已完成轮次，供对照引用是否落后',
            }, `最新 ${latestTurn} 轮`)
            : null,
          h('span', { style: { flex: 1 } }),
          error !== null
            ? h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } }, error)
            : null,
          h('button', {
            type: 'button', className: BTN_PRIMARY,
            disabled: busy,
            onClick: send,
          }, busy ? '发送中…' : '发送')))
    }

    function EmptyState() {
      return h('div', { style: { padding: '16px 14px', fontSize: '14px', opacity: 0.7, lineHeight: 1.8 } },
        h('div', null, '这个会话还没有答疑子会话。'),
        h('div', null, '在下方输入框直接提问，或翻到任意一轮末尾点「答疑」。'))
    }

    /** Keeps a render failure inside this pane, with the message visible. */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failure: null }
      }

      static getDerivedStateFromError(failure) {
        return { failure }
      }

      render() {
        if (this.state.failure !== null && this.state.failure !== undefined) {
          const message = String(this.state.failure && this.state.failure.message ? this.state.failure.message : this.state.failure)
          return h('div', { style: { padding: '14px', fontSize: '13px', lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, '答疑面板渲染出错'),
            h('div', { style: { opacity: 0.75, wordBreak: 'break-all' } }, message))
        }
        return this.props.children
      }
    }

    /** Tab body: draft editor, the child list, and per-row actions. */
    function PanelBody({ sessionId, useSessions, useWorkspaces, SessionProvider, renderSlot }) {
      const bucketValue = useBucket(sessionId)
      // Declared before any derived list: `hasLiveSession` reads them during the
      // same render pass, so they must not be declared later (TDZ).
      const [parentTurn, setParentTurn] = useState(() => cachedParentTurn(sessionId))
      const [liveChildren, setLiveChildren] = useState(() => {
        const cached = cachedChildren(sessionId)
        return cached === undefined ? undefined : new Set(cached)
      })
      // A child created in THIS pane is not necessarily in the Host listing yet;
      // exempting it prevents the "deleted child" guard from bouncing the pane
      // back to the list right after creation.
      const [justCreated, setJustCreated] = useState(null)
      const [sortMode, setSortMode] = useState(() => {
        try {
          const saved = window.localStorage.getItem(SORT_KEY)
          return typeof saved === 'string' && SORT_LABEL[saved] !== undefined ? saved : 'default'
        } catch (_unreadable) {
          return 'default'
        }
      })
      const [sortOpen, setSortOpen] = useState(false)
      const chooseSort = next => {
        setSortMode(next)
        setSortOpen(false)
        try {
          window.localStorage.setItem(SORT_KEY, next)
        } catch (_unwritable) {
          // A blocked localStorage only loses the preference.
        }
      }
      const summaries = typeof useSessions === 'function' ? useSessions(value => value.byId) : undefined
      const ownSummary = summaries === undefined ? undefined : summaries[sessionId]
      // Parent activity that can move its answered Turn forward. `updatedAt`
      // changes with every new parent prompt; `running` changes when its Turn
      // starts and finishes. Either must re-read /progress, otherwise a panel
      // kept mounted in the right sidebar keeps showing the old lag (e.g. 3)
      // and offers "补全历史" but no "同步到最新" after the parent reaches 5.
      const parentActivity = ownSummary !== undefined && ownSummary !== null
        ? `${typeof ownSummary.updatedAt === 'number' ? ownSummary.updatedAt : ''}:${ownSummary.running === true ? '1' : '0'}`
        : ''
      // SessionSummary carries no workspaceId; `cwd` is what `sessions.create`
      // resolves a workspace from, so pass it through instead.
      const parentCwd = ownSummary !== undefined && typeof ownSummary === 'object' && typeof ownSummary.cwd === 'string'
        ? ownSummary.cwd
        : undefined
      // Answer children cannot host children of their own.
      const insideChild = ownSummary !== undefined && ownSummary !== null
        && (ownSummary.origin === 'subagent' || typeof ownSummary.parentId === 'string')

      // Answer children are subagent sessions: the catalog keeps them on the
      // PARENT's `subagentCatalog` projection, not in the global session list
      // (ui-workspace reads the same projection in tree.ts).
      const catalog = ownSummary !== undefined && ownSummary.projectionValues !== undefined && ownSummary.projectionValues !== null
        && Array.isArray(ownSummary.projectionValues.subagentCatalog)
        ? ownSummary.projectionValues.subagentCatalog
        : undefined

      // Only this plugin's children belong in this pane: the parent's catalog
      // also lists the task subagents the main conversation spawns itself.
      const isOwnAnswerChild = (entry) => {
        const label = typeof entry.label === 'string' ? entry.label : ''
        const name = typeof entry.name === 'string' ? entry.name : ''
        return label.startsWith('答疑') || name.startsWith('answer-')
      }

      const detailOf = (id) => (summaries === undefined ? undefined : summaries[id])
      const entryIdOf = (entry) => (entry.sessionId !== undefined ? entry.sessionId : entry.id)

      // The parent catalog is append-only, so a child whose log was deleted
      // still has its creation record there. Drop entries with no live session:
      // the synthesized summary reports `updatedAt: 0`, while a real child has
      // a persisted timestamp. A just-created child stays for 90s of grace.
      const hasLiveSession = (entry) => {
        if (liveChildren !== undefined && !liveChildren.has(entryIdOf(entry))) return false
        const detail = detailOf(entryIdOf(entry))
        if (detail === undefined) return false
        if (typeof detail.updatedAt === 'number' && detail.updatedAt > 0) return true
        const created = typeof entry.createdAt === 'number' ? entry.createdAt : 0
        return created > 0 && Date.now() - created < 90000
      }

      const visible = catalog !== undefined
        ? catalog.filter(isOwnAnswerChild).filter(hasLiveSession)
        : (summaries === undefined
          ? []
          : Object.values(summaries)
            .filter(summary => summary !== undefined && summary !== null
              && summary.parentSessionId === sessionId
              && isOwnChild(summary.id))
            .sort((left, right) => ((right.updatedAt ?? 0) - (left.updatedAt ?? 0))))

      // Sort keys read only what the pane already knows; a missing record is
      // pushed to the end instead of competing with real values.
      const [activityById, setActivityById] = useState({})
      useEffect(() => {
        if (api === null || sortMode !== 'recent') return undefined
        const ids = visible.map(entry => entryIdOf(entry)).slice(0, 40)
        if (ids.length === 0) return undefined
        let cancelled = false
        api.activity(ids).then((map) => {
          if (!cancelled && map !== undefined) setActivityById(map)
        }, () => undefined)
        return () => { cancelled = true }
      }, [sortMode, visible.length])


      const sortKeys = {
        recent: (entry) => {
          const id = entryIdOf(entry)
          // Own-answer time first: syncing must not reshuffle the list.
          if (typeof activityById[id] === 'number') return -activityById[id]
          const detail = detailOf(id)
          const at = detail !== undefined && typeof detail.updatedAt === 'number'
            ? detail.updatedAt
            : (typeof entry.updatedAt === 'number' ? entry.updatedAt : 0)
          return -at
        },
        top: (entry) => {
          const stored = turnOf(entryIdOf(entry))
          return stored === undefined ? Number.POSITIVE_INFINITY : -stored.y
        },
        start: (entry) => {
          const stored = turnOf(entryIdOf(entry))
          return stored === undefined ? Number.POSITIVE_INFINITY : stored.x
        },
        kind: (entry) => {
          const stored = turnOf(entryIdOf(entry))
          if (stored === undefined) return 3
          if (stored.full === true) return 2
          return stored.digest === true ? 1 : 0
        },
      }
      const ordered = sortMode === 'default'
        ? visible
        : visible.slice().sort((left, right) => {
          for (const key of [sortMode, ...SORT_CHAIN.filter(item => item !== sortMode)]) {
            const a = sortKeys[key](left)
            const b = sortKeys[key](right)
            if (a < b) return -1
            if (a > b) return 1
          }
          return 0
        })

      useEffect(() => {
        if (api === null) return
        let changed = false
        for (const entry of ordered) {
          const label = typeof entry.label === 'string' ? entry.label : ''
          const match = /第\s*(\d+)\s*轮/.exec(label)
          if (match !== null && api.promoteTurn(entryIdOf(entry), Number(match[1])) === true) changed = true
        }
        if (changed) setRefreshSignal(value => value + 1)
      }, [ordered])

      useEffect(() => {
        const next = {}
        const finished = []
        for (const entry of ordered) {
          const id = entryIdOf(entry)
          const detail = detailOf(id)
          if (detail === undefined || detail === null || typeof detail.running !== 'boolean') continue
          next[id] = detail.running
          if (previousRunning.current[id] === true && detail.running === false) finished.push(id)
        }
        previousRunning.current = next
        if (finished.length === 0) return
        const stamp = Date.now()
        setDoneAt((previous) => {
          const merged = { ...previous }
          for (const id of finished) merged[id] = stamp
          return merged
        })
      }, [ordered])

      useEffect(() => {
        const timer = window.setInterval(() => {
          setDoneAt((previous) => {
            const now = Date.now()
            let expired = false
            const next = {}
            for (const [id, at] of Object.entries(previous)) {
              if (now - at < 5000) next[id] = at
              else expired = true
            }
            return expired ? next : previous
          })
        }, 500)
        return () => window.clearInterval(timer)
      }, [])

      // Registry-global archive set: archived children render grayed and
      // non-openable, mirroring the workspace list's own archived semantics.
      const archivedIds = typeof useWorkspaces === 'function'
        ? useWorkspaces(state => state.archivedSessionIds)
        : undefined
      const isArchived = id => Array.isArray(archivedIds) && archivedIds.includes(id)

      // Creation opens the child inline, so no "created" banner is needed.
      const [refreshSignal, setRefreshSignal] = useState(0)
      const onSent = useCallback((childId) => {
        if (typeof childId === 'string' && childId !== '') {
          setSelected(childId)
          setJustCreated(childId)
          // Optimistically admit it, so the deleted-child guard cannot fire.
          setLiveChildren((prev) => {
            const next = prev === undefined ? prev : new Set([...prev, childId])
            if (next !== undefined) rememberChildren(sessionId, [...next])
            return next
          })
          setRefreshSignal(value => value + 1)
        }
      }, [])

      // Which child the panel shows inline, and its retained reference.
      const [selected, setSelected] = useState(null)
      const [reference, setReference] = useState(null)
      useEffect(() => {
        if (selected === null || api === null) {
          setReference(null)
          return undefined
        }
        let held = null
        try {
          held = api.retain(selected)
        } catch (_retainFailed) {
          setReference(null)
          return undefined
        }
        setReference(held)
        return () => {
          try {
            held.release()
          } catch (_releaseFailed) {
            // Already released.
          }
        }
      }, [selected])

      // Lag reference: the parent's last finished Turn, refreshed on mount and
      // after each creation. Unknown never counts as zero lag.
      const [syncing, setSyncing] = useState(null)
      // Per-row transient feedback replaces the old global banner.
      const [progress, setProgress] = useState(null)
      // childId -> first Turn of the batch that failed, so the next 同步 resumes
      // there instead of re-sending batches this run already delivered.
      const [resumeAt, setResumeAt] = useState({})
      // childId -> completion timestamp, shown for five seconds after a run ends.
      const [doneAt, setDoneAt] = useState({})
      const previousRunning = useRef({})
      const [flashById, setFlashById] = useState({})
      const [confirmFull, setConfirmFull] = useState(null)
      const [confirmLeft, setConfirmLeft] = useState(0)
      // A pending confirmation self-cancels after five seconds.
      useEffect(() => {
        if (confirmFull === null) {
          setConfirmLeft(0)
          return undefined
        }
        let left = 5
        setConfirmLeft(left)
        const timer = window.setInterval(() => {
          left -= 1
          if (left <= 0) {
            window.clearInterval(timer)
            setConfirmFull(null)
            setConfirmLeft(0)
            setFlashById(previous => ({ ...previous, [confirmFull]: '' }))
            return
          }
          setConfirmLeft(left)
        }, 1000)
        return () => window.clearInterval(timer)
      }, [confirmFull])
      const flash = useCallback((childId, text) => {
        setFlashById(previous => ({ ...previous, [childId]: text }))
        window.setTimeout(() => {
          setFlashById(previous => (previous[childId] === text ? { ...previous, [childId]: '' } : previous))
        }, 6000)
      }, [])
      const onSync = useCallback((childId, fromTurn, full, toTurn) => {
        if (api === null || syncing !== null) return
        setSyncing(childId)
        setProgress({ id: childId, kind: full === true ? 'repair' : 'sync', text: '进行中…' })
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
        api.sync(
          sessionId,
          childId,
          typeof fromTurn === 'number' ? fromTurn : undefined,
          full === true,
          typeof toTurn === 'number' ? toTurn : undefined,
        )
          .then(async (start) => {
            if (start.count === 0 || start.jobId === null || start.jobId === undefined) {
              setSyncing(null)
              setProgress(null)
              flash(childId, '没有新的内容可同步')
              return
            }
            setProgress({ id: childId, kind: full === true ? 'repair' : 'sync', text: `0/${start.batches} 批…` })
            for (let tick = 0; tick < 900; tick += 1) {
              await wait(500)
              const state = await api.syncState(start.jobId)
              if (state === null) {
                setSyncing(null)
                setProgress(null)
                flash(childId, '同步状态查询失败，可再点「同步到最新」')
                return
              }
              if (state.status === 'running') {
                setProgress({ id: childId, kind: full === true ? 'repair' : 'sync', text: `${state.done}/${state.total} 批…` })
                continue
              }
              setSyncing(null)
              setProgress(null)
              if (state.status === 'error') {
                if (typeof state.resumeFrom === 'number') {
                  setResumeAt(previous => ({ ...previous, [childId]: state.resumeFrom }))
                }
                flash(
                  childId,
                  typeof state.resumeFrom === 'number'
                    ? `同步中断（已完成 ${state.done}/${state.total} 批），再点「同步到最新」将从第 ${state.resumeFrom} 轮续传`
                    : `同步中断（已完成 ${state.done}/${state.total} 批）`,
                )
                return
              }
              const delivered = typeof state.deliveredLast === 'number' ? state.deliveredLast : start.last
              advanceSpan(childId, delivered, full === true)
              setResumeAt((previous) => {
                if (previous[childId] === undefined) return previous
                const next = { ...previous }
                delete next[childId]
                return next
              })
              flash(childId, `已${full === true ? '补全' : '同步'}第 ${start.first}–${delivered} 轮`)
              setRefreshSignal(value => value + 1)
              return
            }
            setSyncing(null)
            setProgress(null)
            flash(childId, '同步超时，可再点「同步到最新」')
          })
          .catch((failure) => {
            setSyncing(null)
            setProgress(null)
            flash(childId, failure !== null && typeof failure === 'object' && typeof failure.message === 'string'
              ? failure.message
              : '同步失败')
          })
      }, [sessionId, syncing, flash])

      // Keeps the lag reference and the authoritative child set current.
      useEffect(() => {
        if (api === null) return undefined
        let cancelled = false
        let request = 0
        const refresh = () => {
          const ticket = ++request
          api.parentTurn(sessionId).then((state) => {
            if (cancelled || ticket !== request) return
            if (typeof state.turn === 'number') {
              setParentTurn(state.turn)
              rememberParentTurn(sessionId, state.turn)
            }
            if (Array.isArray(state.children)) {
              setLiveChildren(new Set(state.children))
              rememberChildren(sessionId, state.children)
            }
            // Seed x/y once for children created before spans were tracked; after
            // that the pane relies on its own record and never scans logs again.
            if (!Array.isArray(state.children)) return
            const unknown = state.children.filter(childId => !isOwnChild(childId)).slice(0, 40)
            if (unknown.length === 0) return
            api.coverage(unknown).then((coverage) => {
              if (cancelled || ticket !== request || coverage === undefined) return
              seedCoverage(coverage)
              setRefreshSignal(value => value + 1)
            }, () => undefined)
          }, () => undefined)
        }
        refresh()
        const onFocus = () => refresh()
        const onVisibility = () => { if (document.visibilityState === 'visible') refresh() }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          cancelled = true
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [sessionId, refreshSignal, parentActivity])

      // An archived — or deleted — child must not stay open in the pane.
      useEffect(() => {
        if (selected === null) return
        if (isArchived(selected)) { setSelected(null); return }
        if (selected === justCreated) return
        if (liveChildren !== undefined && !liveChildren.has(selected)) setSelected(null)
      }, [selected, archivedIds, liveChildren, justCreated])

      if (selected !== null) {
        const canEmbed = typeof SessionProvider === 'function' && typeof renderSlot === 'function'
        return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' } },
          h('style', null, ANSWER_CSS),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
            h('button', { type: 'button', className: BTN, onClick: () => setSelected(null) }, '← 列表'),
            h('span', { style: { flex: 1 } }),
            h('button', {
              type: 'button', className: BTN,
              onClick: () => { if (api !== null) api.openSession(selected) },
            }, '主视图打开'),
            h('button', {
              type: 'button', className: BTN_DANGER,
              title: '归档后返回列表；随时可以取消归档',
              onClick: () => {
                if (api === null) return
                void api.archive(selected)
                setSelected(null)
              },
            }, '归档')),
          // Mirror ui-subagent's SidebarChat.module.css `.root`: a flex box
          // with a definite 100% height and min-*:0. ChatView owns its own
          // scroller (ChatView.module.css:29 overflow-y:auto) and only works
          // when this chain is definite; a plain block + overflow:hidden broke it.
          h('div', {
            style: {
              flex: 1,
              display: 'flex',
              width: '100%',
              height: '100%',
              minWidth: 0,
              minHeight: 0,
            },
          },
            !canEmbed
              ? h('div', { style: { padding: '14px', fontSize: '13px', opacity: 0.7, lineHeight: 1.7 } },
                '当前宿主不为 tab 注入 SessionProvider，无法内嵌对话。',
                h('div', null, '请点“主视图打开”。'))
              : reference === null
                ? h('div', { style: { padding: '14px', fontSize: '13px', opacity: 0.7 } }, '正在打开子会话…')
                : h(SessionProvider, { session: reference }, renderSlot('answer-sidebar.conversation', {}))))
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' } },
        h('style', null, ANSWER_CSS),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
          h('span', { style: { fontSize: '16px', fontWeight: 600 } }, '答疑子会话'),
          h('span', { style: { fontSize: '14px', opacity: 0.55 } }, `${visible.length} 个`),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button', className: BTN,
            title: '切换排序方式',
            onClick: () => setSortOpen(open => !open),
          }, `排序：${SORT_LABEL[sortMode]} ${sortOpen ? '▴' : '▾'}`)),
        sortOpen
          ? h('div', {
            style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '8px 10px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
          }, SORT_OPTIONS.map(option => h('button', {
            key: option.id,
            type: 'button',
            className: sortMode === option.id ? BTN + ' dsh-answer-chip-on' : BTN,
            onClick: () => chooseSort(option.id),
          }, option.label)))
          : null,
        h('div', { style: { flex: 1, overflowY: 'auto' } },
          visible.length === 0
            ? h(EmptyState)
            : ordered.map((entry) => {
              // Catalog entries carry `id`; session summaries carry `sessionId`.
              const id = entry.sessionId !== undefined ? entry.sessionId : entry.id
              const detail = summaries === undefined ? undefined : summaries[id]
              const creationTitle = typeof entry.label === 'string' ? entry.label.trim() : ''
              const sessionTitle = detail !== undefined && typeof detail.title === 'string' ? detail.title.trim() : ''
              // The Session title is the readable, summarised name; the durable
              // creation label only survives as a tooltip/provenance hint.
              const label = sessionTitle !== ''
                ? sessionTitle
                : (creationTitle !== '' ? creationTitle : `答疑 ${String(id).replace('session-', '').slice(0, 8)}`)
              const updatedAt = detail !== undefined && typeof detail.updatedAt === 'number'
                ? detail.updatedAt
                : (typeof entry.updatedAt === 'number' ? entry.updatedAt : 0)
              const creationLabel = typeof entry.label === 'string' ? entry.label : ''
              const turnMatch = /第\s*(\d+)\s*轮/.exec(creationLabel)
              const stored = turnOf(id)
              const storedTurn = stored === undefined ? undefined : stored.y
              const isFullInherit = stored !== undefined && stored.full === true
              const isDigest = stored !== undefined && stored.digest === true
              const isSearch = (stored !== undefined && stored.mode === 'search') || creationLabel.includes('自动搜索')
              const rowTurn = typeof storedTurn === 'number'
                ? storedTurn
                : (turnMatch !== null ? Number(turnMatch[1]) : undefined)
              const coverage = stored !== undefined
                ? spanLabel(stored)
                : (turnMatch !== null ? turnMatch[1] : '')
              const archived = isArchived(id)
              const isRunning = detail !== undefined && detail !== null && detail.running === true
              const lag = typeof storedTurn === 'number' && typeof parentTurn === 'number' ? parentTurn - rowTurn : 0
              const shortId = String(id).replace('session-', '').slice(0, 8)
              const runningKind = progress !== null && progress.id === id ? progress.kind : null
              const statusText = progress !== null && progress.id === id
                ? `${progress.kind === 'repair' ? '补全历史' : '同步'}中 ${progress.text}`
                : (flashById[id] === undefined ? '' : flashById[id])
              // Repair only means something when the child starts after Turn 1.
              const canRepair = stored !== undefined && typeof stored.x === 'number' && stored.x > 1
              const rowTop = h('div', { style: rowTopStyle },
                archived
                  ? h('span', { style: { ...chipStyle, background: 'color-mix(in srgb,var(--dsw-alias-label-primary) 16%,transparent)' } }, '已归档')
                  : null,
                isSearch
                  ? h('span', {
                    style: {
                      ...chipStyle,
                      color: 'var(--dsw-alias-state-warn-primary)',
                      background: 'color-mix(in srgb,var(--dsw-alias-state-warn-primary) 16%,transparent)',
                    },
                    title: '创建时只带最后一轮；信息不足时它用关键词回主会话检索段落，上下文轮数不固定',
                  }, '自动搜索')
                  : (coverage === ''
                    ? null
                    : h('span', {
                    style: { ...chipStyle, maxWidth: '46%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    title: isFullInherit
                      ? `创建时完整继承主会话，覆盖第 ${coverage} 轮`
                      : (isDigest
                        ? `主会话历史被压缩成摘要后交给它，覆盖第 ${coverage} 轮`
                        : `该子会话实际带有主会话第 ${coverage} 轮的内容`),
                  }, `${isFullInherit ? '继承 ' : (isDigest ? '摘要 ' : '')}${coverage} 轮`)),
                h('span', {
                  style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                  title: shortId + ' · ' + label,
                }, label),
                h('span', { style: { fontSize: '13px', opacity: 0.5, whiteSpace: 'nowrap' } }, relativeTime(updatedAt)))
              const rowBottom = h('div', { style: rowBottomStyle },
                archived
                  ? h('button', {
                    type: 'button', className: BTN,
                    title: '取消归档后即可继续查看与追问',
                    onClick: () => { void api.unarchive(id) },
                  }, '取消归档')
                  : h(React.Fragment, null,
                    (!isSearch && (lag > 0 || runningKind === 'sync'))
                      ? h('button', {
                        type: 'button', className: BTN_PRIMARY,
                        title: '同步到最新：把主会话从该子会话的覆盖终点之后新增的轮次推进过来（x ~ 当前轮）；若上次中断则从断点续传',
                        onClick: () => {
                          const resume = resumeAt[id]
                          // `fromTurn` is exclusive, so resume one Turn earlier.
                          onSync(id, typeof resume === 'number' ? resume - 1 : rowTurn)
                        },
                      }, runningKind === 'sync' ? '同步中…' : '同步到最新')
                      : null,
                    (!isSearch && (canRepair || runningKind === 'repair'))
                      ? h('button', {
                        type: 'button', className: confirmFull === id ? BTN_WARN + ' dsh-answer-chip-on' : BTN_WARN,
                        title: '只补齐历史：从第 1 轮重发到该子会话已有的终点（1 ~ y），不会把主会话后来的轮次带进来',
                        onClick: () => {
                          if (confirmFull === id) {
                            setConfirmFull(null)
                            onSync(id, 0, true, typeof rowTurn === 'number' ? rowTurn : undefined)
                            return
                          }
                          setConfirmFull(id)
                          flash(id, '再点一次「确认补全历史」即可从第 1 轮重发到现有终点')
                        },
                      }, runningKind === 'repair'
                        ? '补全中…'
                        : (confirmFull === id ? `确认补全历史 (${confirmLeft}s)` : '补全历史'))
                      : null,
                    h('button', {
                      type: 'button', className: BTN,
                      title: '在右侧边栏打开该子会话对话（不切换主视图）',
                      onClick: () => setSelected(id),
                    }, '侧栏打开'),
                    h('button', {
                      type: 'button', className: BTN,
                      title: '在主视图打开该子会话（会离开当前对话）',
                      onClick: () => api.openSession(id),
                    }, '主视图'),
                    h('button', {
                      type: 'button', className: BTN_DANGER,
                      title: '归档后灰显、不可查看与追问，可随时取消归档（不删除任何数据）',
                      onClick: () => { void api.archive(id) },
                    }, '归档')),
                statusText !== ''
                  ? h('span', { style: { marginLeft: 'auto', fontSize: '12px', opacity: 0.7, whiteSpace: 'nowrap' } }, statusText)
                  : (isRunning
                    ? h('span', {
                      className: 'dsh-answer-running',
                      style: { marginLeft: 'auto' },
                      title: '该子会话正在运行',
                      'aria-label': '运行中',
                    }, h('svg', {
                      className: 'dsh-answer-spin',
                      width: 18,
                      height: 18,
                      viewBox: '0 0 24 24',
                      fill: 'none',
                      'aria-hidden': 'true',
                    },
                    h('circle', {
                      cx: 12,
                      cy: 12,
                      r: 9,
                      stroke: 'currentColor',
                      strokeWidth: 3,
                      strokeDasharray: '42 14',
                      strokeLinecap: 'round',
                    })))
                    : (doneAt[id] !== undefined && Date.now() - doneAt[id] < 5000
                      ? h('span', {
                        style: {
                          marginLeft: 'auto',
                          fontSize: '13px',
                          whiteSpace: 'nowrap',
                          color: 'var(--dsw-alias-state-success-primary)',
                        },
                        title: '该子会话刚刚完成',
                      }, '已完成')
                      : null)))
              return h('div', { key: id, style: archived ? { ...rowWrapStyle, opacity: 0.55 } : rowWrapStyle }, rowTop, rowBottom)
            })),
        // Composer block: one permanent editor owns the bottom of the pane.
        h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l1)' } },
          insideChild
            ? h('div', {
              style: {
                padding: '12px', fontSize: '13px', lineHeight: 1.6,
                color: 'var(--dsw-alias-label-secondary)',
              },
            }, '这是答疑子会话，不能再在这里创建子会话。需要继续答疑，请回到主会话使用。')
            : h(DraftEditor, {
              key: 'composer',
              sessionId,
              draft: bucketValue.draft === null ? EMPTY_DRAFT : bucketValue.draft,
              cwd: parentCwd,
              onSent,
              latestTurn: parentTurn,
            })))
    }

    /**
     * Hint under the official subagent tree: archived answer children stay
     * listed there (that surface does not filter archived sessions) and opening
     * one bounces back to the main page, so say why once.
     */
    function ArchivedHint({ sessionId, useSessions, useWorkspaces }) {
      const summaries = typeof useSessions === 'function' ? useSessions(state => state.byId) : undefined
      const archivedIds = typeof useWorkspaces === 'function' ? useWorkspaces(state => state.archivedSessionIds) : undefined
      if (summaries === undefined || summaries === null || !Array.isArray(archivedIds)) return null
      const summary = summaries[sessionId]
      const catalog = summary !== undefined && summary !== null && summary.projectionValues !== undefined
        ? summary.projectionValues.subagentCatalog
        : undefined
      if (!Array.isArray(catalog)) return null
      const count = catalog.filter((entry) => {
        const label = typeof entry.label === 'string' ? entry.label : ''
        const name = typeof entry.name === 'string' ? entry.name : ''
        const id = entry.sessionId !== undefined ? entry.sessionId : entry.id
        return (label.startsWith('答疑') || name.startsWith('answer-')) && archivedIds.includes(id)
      }).length
      if (count === 0) return null
      return h('div', {
        style: {
          padding: '6px 10px', fontSize: '12px', lineHeight: 1.6,
          color: 'var(--dsw-alias-label-secondary)',
        },
      }, `此处有 ${count} 个已归档的答疑子会话：仍会列出，但打开会返回主页。到「答疑」面板点「取消归档」即可恢复。`)
    }

    /** Tab body with its own boundary, so one failure never blanks the pane. */
    function Panel(props) {
      return h(PanelBoundary, null, h(PanelBody, props))
    }

    // ------------------------------------------------------------------ apply
    return {
      inject: ['slots', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace', 'layout', 'workspaces'],
      apply(ctx) {
        const disposers = []

        async function withSession(sessionId, run) {
          const reference = ctx.sessions.retain(sessionId, { source: SOURCE })
          try {
            const binding = await reference.ready
            const session = binding !== null && binding !== undefined ? binding.session : undefined
            if (session === undefined) throw new Error('子会话未就绪')
            return await run(session)
          } finally {
            reference.release()
          }
        }

        api = {
          async startChild(parentId, request) {
            // Creation and the first prompt are one Host-side activation; the
            // child is delivered its question before this call returns.
            const response = await fetch('/answer-sidebar/create', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                parentSessionId: parentId,
                mode: request.mode === 'full' || request.mode === 'digest' || request.mode === 'search' ? request.mode : 'quote',
                question: request.question,
                ...(typeof request.quote === 'string' && request.quote !== '' ? { quote: request.quote } : {}),
                ...(typeof request.selection === 'string' && request.selection !== '' ? { selection: request.selection } : {}),
                ...(request.mode === 'full'
                  ? { label: '答疑 · 完整继承' }
                  : (request.mode === 'digest'
                    ? { label: '答疑 · 全文摘要' }
                    : (request.mode === 'search'
                      ? { label: '答疑 · 自动搜索' }
                      : (typeof request.turn === 'number' ? { turn: request.turn, label: `答疑 · 第 ${request.turn} 轮` } : {})))),
              }),
            })
            const payload = await response.json().catch(() => null)
            if (payload === null || payload.ok !== true || typeof payload.sessionId !== 'string') {
              const reason = payload !== null && typeof payload.error === 'string' ? payload.error : `创建失败（HTTP ${response.status}）`
              throw new Error(reason)
            }
            const childId = payload.sessionId
            rememberTurn(childId, payload.turn, request.mode === 'full', request.mode === 'digest', request.mode)
            // No rename: the Host's auto-generated title summarises the question,
            // and our own label used to fight it (and lose) anyway.
            // Clear the draft so the editor does not keep the sent question.
            setDraft(parentId, null)
            return childId
          },
          openDraft(parentId, turn, quote, text, selection) {
            setDraft(parentId, {
              turn: typeof turn === 'number' ? turn : null,
              mode: 'quote',
              text: typeof text === 'string' ? text : '',
              quote: typeof quote === 'string' ? quote : '',
              selection: typeof selection === 'string' ? selection : '',
              at: Date.now(),
            })
            api.openManager()
          },
          clearDraft(parentId) {
            setDraft(parentId, null)
          },
          /** One-time repair for quote children recorded as Turn 1 by the old duplicate write. */
          promoteTurn(childId, turn) {
            const base = normalizeEntry(turns[childId])
            if (base === undefined || typeof turn !== 'number' || turn <= 1) return
            if (!(base.x === 1 && base.y === 1)) return
            if (base.full === true || base.digest === true || base.mode === 'search') return
            turns = { ...turns, [childId]: { x: turn, y: turn, full: false, digest: false } }
            persistTurns()
            return true
          },
          setDraftTurn(parentId, turn) {
            const current = bucket(parentId)
            // The permanent composer renders EMPTY_DRAFT when the bucket holds no
            // draft, so selecting a Turn used to return here and the label stayed
            // on "最近一轮" while creation quoted the newest Turn anyway.
            const base = current.draft === null || current.draft === undefined
              ? { turn: null, mode: 'quote', text: '', quote: '', selection: '', at: Date.now() }
              : current.draft
            setDraft(parentId, {
              ...base,
              turn: typeof turn === 'number' ? turn : null,
              mode: 'quote',
              at: base.at,
            })
          },
          /** The Session the main view currently shows, for entries without one. */
          activeSession() {
            try {
              const snapshot = ctx.sessions.list.getSnapshot()
              const byId = snapshot === null || snapshot === undefined ? undefined : snapshot.byId
              if (byId === undefined || byId === null) return undefined
              for (const summary of Object.values(byId)) {
                const retained = summary === null || summary === undefined ? undefined : summary.retainedBy
                if (retained !== undefined && retained !== null
                  && typeof retained.mainView === 'number' && retained.mainView > 0) {
                  // Summaries expose the id as `id`; older builds used `sessionId`.
                  return summary.sessionId !== undefined ? summary.sessionId : summary.id
                }
              }
            } catch (_unavailable) {
              // No session list yet.
            }
            return undefined
          },
          /** Whether a Session is itself an answer child (no nesting allowed). */
          isChildSession(sessionId) {
            if (typeof sessionId !== 'string') return false
            try {
              const snapshot = ctx.sessions.list.getSnapshot()
              const byId = snapshot === null || snapshot === undefined ? undefined : snapshot.byId
              if (byId === undefined || byId === null) return false
              const summary = byId[sessionId]
              if (summary === null || summary === undefined) return false
              return summary.origin === 'subagent' || typeof summary.parentId === 'string'
            } catch (_unavailable) {
              return false
            }
          },
          /** Retain a Session for the panel's embedded conversation. */
          retain(sessionId) {
            return ctx.sessions.retain(sessionId, { source: SOURCE, facets: { conversation: true } })
          },
          /** Archive quietly: archived children keep their files and can return. */
          async archive(sessionId) {
            try {
              await ctx.workspaces.archiveSession(sessionId, { stopActivity: true })
            } catch (_archiveFailed) {
              // An unknown or already archived id needs no report.
            }
          },
          async unarchive(sessionId) {
            try {
              await ctx.workspaces.unarchiveSession(sessionId)
            } catch (_unarchiveFailed) {
              // Same for an id that was never archived.
            }
          },
          /** Start one sync job; progress is polled through `syncState`. */
          async sync(parentSessionId, childSessionId, fromTurn, full, toTurn) {
            const response = await fetch('/answer-sidebar/sync', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                parentSessionId,
                childSessionId,
                ...(full === true ? { full: true } : {}),
                ...(typeof fromTurn === 'number' ? { fromTurn } : {}),
                ...(typeof toTurn === 'number' ? { toTurn } : {}),
              }),
            })
            const payload = await response.json().catch(() => null)
            if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
              const reason = payload !== null && typeof payload === 'object' && typeof payload.error === 'string'
                ? payload.error
                : `同步失败（HTTP ${response.status}）`
              throw new Error(reason)
            }
            return payload
          },
          /** Own-answer timestamps, ignoring injects this plugin made. */
          async activity(childIds) {
            if (!Array.isArray(childIds) || childIds.length === 0) return undefined
            try {
              const response = await fetch('/answer-sidebar/activity?children=' + encodeURIComponent(childIds.join(',')))
              const payload = await response.json()
              if (payload !== null && typeof payload === 'object' && payload.ok === true
                && payload.activity !== null && typeof payload.activity === 'object') {
                return payload.activity
              }
            } catch (_unreachable) {
              // Falls back to the Session timestamp.
            }
            return undefined
          },
          /** Turns a draft may quote, newest first. */
          async turns(parentSessionId, limit) {
            try {
              const response = await fetch('/answer-sidebar/turns?parent=' + encodeURIComponent(parentSessionId)
                + '&limit=' + encodeURIComponent(String(typeof limit === 'number' ? limit : 40)))
              const payload = await response.json()
              if (payload !== null && typeof payload === 'object' && payload.ok === true && Array.isArray(payload.turns)) {
                return payload.turns
              }
            } catch (_unreachable) {
              // The picker stays empty rather than showing stale Turns.
            }
            return undefined
          },
          /** One-off span measurement for children with no local record. */
          async coverage(childIds) {
            if (!Array.isArray(childIds) || childIds.length === 0) return undefined
            try {
              const response = await fetch('/answer-sidebar/coverage?children=' + encodeURIComponent(childIds.join(',')))
              const payload = await response.json()
              if (payload !== null && typeof payload === 'object' && payload.ok === true
                && payload.coverage !== null && typeof payload.coverage === 'object') {
                return payload.coverage
              }
            } catch (_unreachable) {
              // No record is better than a wrong one.
            }
            return undefined
          },
          /** Current progress of one sync job. */
          async syncState(jobId) {
            const response = await fetch(`/answer-sidebar/sync/state?job=${encodeURIComponent(jobId)}`)
            const payload = await response.json().catch(() => null)
            if (payload === null || typeof payload !== 'object' || payload.ok !== true) return null
            return payload
          },
          /** Parent progress plus the children that really still exist. */
          async parentTurn(sessionId) {
            try {
              const response = await fetch(`/answer-sidebar/progress?parent=${encodeURIComponent(sessionId)}`)
              const payload = await response.json()
              if (payload !== null && typeof payload === 'object' && payload.ok === true) {
                return {
                  turn: typeof payload.turn === 'number' ? payload.turn : undefined,
                  children: Array.isArray(payload.children) ? payload.children : undefined,
                  coverage: payload.coverage !== null && typeof payload.coverage === 'object' ? payload.coverage : undefined,
                }
              }
            } catch (_unreachable) {
              // Treated as "unknown", never as zero lag.
            }
            return { turn: undefined, children: undefined }
          },
          openSession(sessionId) {
            ctx.uiWorkspace.openSession(sessionId)
          },
          openWorkspace(workspaceId, adopt) {
            return ctx.uiWorkspace.openWorkspace(workspaceId, adopt)
          },
          openManager() {
            try {
              ctx.sidebarRight.openTab(TAB_KIND)
            } catch (_noController) {
              try {
                ctx.layout.openRightbar(true, false)
              } catch (_noLayout) {
                // Neither opener exists: the tab is still reachable by hand.
              }
            }
          },
        }

        disposers.push(ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions', id: 'answer-sidebar-action', order: 30,
        }, AnswerAction)))

        disposers.push(ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => '答疑', keepMounted: true,
          guide: [{
            id: 'answer-sessions', order: 45,
            title: () => '答疑子会话',
            description: () => '为一轮对话或一个术语开独立答疑，不占用主会话上下文',
          }],
        }))

        // Declaring a child slot is what unlocks renderSlot + SessionProvider
        // on the tab body (scoped-slots.tsx:624-638); we declare our own
        // instead of borrowing subagent's single `sidebar.chat.conversation`.
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          children: { 'answer-sidebar.conversation': { kind: 'single', scope: 'session' } },
        }, Panel)))

        disposers.push(ctx.slots.inject('answer-sidebar.conversation', () => ctx.slots.register({
          name: 'answer-sidebar.conversation',
        }, ConversationHost)))

        disposers.push(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title', key: TAB_ID,
        }, TabTitle)))

        disposers.push(ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'answer-sidebar-selection', order: 60,
        }, SelectionEntry)))

        ctx.effect(() => () => {
          for (const dispose of disposers.reverse()) {
            try { dispose() } catch (_disposeFailed) { /* best effort */ }
          }
          api = null
        })
      },
    }
  },
})
