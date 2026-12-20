// Adapted from Rare UI https://rareui.com — Copyright (c) 2026 Swami Malode. See LICENSE.rare-ui.
import { ChevronsUpDown, Search } from 'lucide-react'
import {
    AnimatePresence,
    animate,
    motion,
    useReducedMotion,
    type AnimationPlaybackControls,
    type Transition,
    type Variants,
} from 'motion/react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { WorkspacePicker } from '../../design-reference/library/react/Composer'
type Phase = 'closed' | 'open' | 'closing'
type Point = { x: number; y: number }


const PANEL_RADIUS = 16

const EDGE = 8
const OPEN: Transition = { type: 'spring', duration: 0.42, bounce: 0.14 }
const CLOSE: Transition = { type: 'spring', duration: 0.36, bounce: 0.06 }
const SLIDE: Transition = { type: 'spring', duration: 0.3, bounce: 0.12 }
const INSTANT: Transition = { duration: 0 }

const swapVariants: Variants = {
    enter: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
    center: { opacity: 1, scale: 1, filter: 'blur(0px)' },
    exit: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
}

export function ModelPicker({ picker }: { picker: WorkspacePicker }) {
    const reduced = !!useReducedMotion()
    const listId = useId()
    const searchable = !!picker.id
    const PANEL_WIDTH = Math.min(308, window.innerWidth - 2 * EDGE)
    const [phase, setPhase] = useState<Phase>('closed')
    const [query, setQuery] = useState('')
    const rootRef = useRef<HTMLDivElement>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const triggerIconRef = useRef<HTMLSpanElement>(null)
    const surfaceRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    const placeRef = useRef<Point>({ x: 0, y: 0 })
    const runningRef = useRef<AnimationPlaybackControls[]>([])
    const open = phase === 'open'
    const show = () => {
        if (picker.disabled || phase !== 'closed') return
        setQuery('')
        setPhase('open')
        picker.onOpen?.()
    }
    const close = (focus = true) => {
        if (!open) return
        setPhase(reduced ? 'closed' : 'closing')
        if (focus) triggerRef.current?.focus({ preventScroll: true })
    }

    // the panel is laid out in place from the first frame; a pill-shaped window opens around the chosen row and later folds back onto it
    useLayoutEffect(() => {
        const root = rootRef.current
        const trigger = triggerRef.current
        const pillIcon = triggerIconRef.current
        const surface = surfaceRef.current
        const content = contentRef.current
        const list = listRef.current
        if (phase === 'closed' || !root || !trigger || !pillIcon || !surface || !content || !list) {
            return
        }

        const pillWidth = trigger.offsetWidth
        const pillHeight = trigger.offsetHeight
        const height = content.offsetHeight
        const rootRect = root.getBoundingClientRect()
        // screen rects include any zoom or scale above the picker, while offsets and styles are in local pixels
        const scale = rootRect.width / root.offsetWidth || 1

        // the content offset that sits a row's icon and center exactly on the pill's
        const alignTo = (row: Element | null | undefined): Point | null => {
            const icon = row?.querySelector('[data-slot="model-picker-icon"]')
            if (!row || !icon) {
                return null
            }
            const box = content.getBoundingClientRect()
            const rowRect = row.getBoundingClientRect()
            return {
                x: (pillIcon.getBoundingClientRect().left - rootRect.left - (icon.getBoundingClientRect().left - box.left)) / scale,
                y: pillHeight / 2 - (rowRect.top + rowRect.height / 2 - box.top) / scale,
            }
        }
        const pillWindow = (at: Point) => {
            const top = -at.y
            const left = -at.x
            const right = PANEL_WIDTH - left - pillWidth
            const bottom = height - top - pillHeight
            return `inset(${top}px ${right}px ${bottom}px ${left}px round ${pillHeight / 2}px)`
        }
        const fullWindow = `inset(0px 0px 0px 0px round ${PANEL_RADIUS}px)`

        runningRef.current.forEach((control) => control.stop())
        runningRef.current = []

        if (phase === 'open') {
            const row = list.querySelector<HTMLElement>('[aria-checked="true"]')
            if (row && list.scrollHeight > list.clientHeight) {
                list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2
            }
            const aligned = alignTo(row) ?? { x: 0, y: 0 }
            const place = {
                x: Math.max(
                    (EDGE - rootRect.left) / scale,
                    Math.min(aligned.x, (window.innerWidth - EDGE - rootRect.left) / scale - PANEL_WIDTH),
                ),
                y: Math.max((EDGE - rootRect.top) / scale, -height - EDGE),
            }
            placeRef.current = place

            content.style.transform = `translateX(${place.x}px) translateY(${place.y}px)`
            ;(searchable ? inputRef.current : list)?.focus({ preventScroll: true })

            if (reduced) {
                content.style.clipPath = fullWindow
                Object.assign(surface.style, {
                    left: `${place.x}px`,
                    top: `${place.y}px`,
                    width: `${PANEL_WIDTH}px`,
                    height: `${height}px`,
                    borderRadius: `${PANEL_RADIUS}px`,
                    opacity: '1',
                })
                return
            }
            content.style.clipPath = pillWindow(place)
            runningRef.current = [
                animate(content, { clipPath: fullWindow }, OPEN),
                animate(
                    surface,
                    {
                        left: [0, place.x],
                        top: [0, place.y],
                        width: [pillWidth, PANEL_WIDTH],
                        height: [pillHeight, height],
                        borderRadius: [pillHeight / 2, PANEL_RADIUS],
                    },
                    OPEN,
                ),
                animate(surface, { opacity: [0, 1] }, { duration: 0.12 }),
            ]
            return
        }

        // closing: the row being folded into rides back to the pill while everything around it clips away
        const from = placeRef.current
        const row = list.querySelector('[aria-checked="true"]')
        const rowRect = row?.getBoundingClientRect()
        const listRect = list.getBoundingClientRect()
        // a row scrolled out of the list is hidden by its overflow, so folding onto it would end on an empty window
        const visible = rowRect && rowRect.top >= listRect.top - 1 && rowRect.bottom <= listRect.bottom + 1
        const aligned = visible ? alignTo(row) : null
        const to = aligned ?? from
        runningRef.current = [
            animate(content, { x: [from.x, to.x], y: [from.y, to.y], clipPath: pillWindow(to) }, CLOSE),
            animate(content, { opacity: aligned ? 1 : 0 }, { duration: 0.12 }),
            animate(
                surface,
                { left: 0, top: 0, width: pillWidth, height: pillHeight, borderRadius: pillHeight / 2 },
                CLOSE,
            ),
            animate(surface, { opacity: 0 }, { duration: 0.2, delay: 0.1 }),
        ]
        const finish = runningRef.current
        Promise.all(finish.map((control) => control.finished)).then(() => {
            if (runningRef.current === finish) {
                setPhase('closed')
            }
        })
    }, [phase, reduced, searchable])

    useEffect(() => () => runningRef.current.forEach((control) => control.stop()), [])
    useEffect(() => {
        if (!open) {
            return
        }
        const outside = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) {
                close(false)
            }
        }
        const resize = () => close(false)
        document.addEventListener('pointerdown', outside)
        window.addEventListener('resize', resize)
        return () => {
            document.removeEventListener('pointerdown', outside)
            window.removeEventListener('resize', resize)
        }
    })

    useLayoutEffect(() => {
        const content = contentRef.current
        const surface = surfaceRef.current
        const root = rootRef.current
        if (!open || !content || !surface || !root) return
        if (picker.disabled) { setPhase('closed'); return }
        const observer = new ResizeObserver(() => {
            const height = content.offsetHeight
            const y = Math.max(EDGE - root.getBoundingClientRect().top, -height - EDGE)
            if (Math.abs(y - placeRef.current.y) < 0.5) return
            placeRef.current.y = y
            animate(surface, { top: y, height }, reduced ? INSTANT : SLIDE)
            animate(content, { y }, reduced ? INSTANT : SLIDE)
        })
        observer.observe(content)
        return () => observer.disconnect()
    }, [open, reduced, picker.disabled])

    return <div ref={rootRef} data-slot="model-picker" className="rare-picker"
        onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false)
        }}
        onKeyDown={event => {
            if (event.key === 'Escape' && open) {
                event.preventDefault()
                event.stopPropagation()
                close()
            }
        }}>
        <button type="button" ref={triggerRef} id={picker.id} aria-label={picker.label}
            data-unavailable={picker.unavailable || undefined} disabled={picker.disabled} aria-haspopup="dialog" aria-expanded={open}
            aria-controls={open ? listId : undefined} className="rare-pill"
            onClick={() => open ? close() : show()}
            onKeyDown={event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    show()
                }
            }}>
            <span ref={triggerIconRef}>
                <AnimatePresence initial={false} mode="wait">
                    <motion.span className="rare-name" key={picker.label} variants={swapVariants}
                        initial="enter" animate="center" exit="exit" transition={reduced ? INSTANT : SLIDE}>
                        {picker.trigger}
                    </motion.span>
                </AnimatePresence>
            </span>
            <ChevronsUpDown size={14} />
        </button>
        {phase !== 'closed' && <>
            <div ref={surfaceRef} aria-hidden className="rare-surface" />
            <div ref={contentRef} role="dialog" aria-label="Choose model" id={listId}
                data-slot="model-picker-panel" className="rare-panel" inert={!open}
                style={{ width: PANEL_WIDTH }}>
                {searchable && <label className="rare-search">
                    <Search size={15} />
                    <input ref={inputRef} value={query} onChange={event => setQuery(event.target.value)}
                        aria-label="Search models" placeholder="Search models" autoComplete="off"
                        onKeyDown={event => {
                            if (!['Enter','ArrowDown','ArrowUp'].includes(event.key)) return
                            event.preventDefault()
                            if (event.nativeEvent.isComposing) return
                            const choices = listRef.current?.querySelectorAll<HTMLButtonElement>('[role=radio]:enabled')
                            const choice = choices?.[event.key === 'ArrowUp' ? choices.length - 1 : 0]
                            if (event.key === 'Enter') choice?.click()
                            else choice?.focus()
                        }} />
                </label>}
                <div ref={listRef} tabIndex={-1} className="rare-list">
                    {picker.account(query.trim().toLowerCase(), () => close())}
                </div>
            </div>
        </>}
    </div>
}
