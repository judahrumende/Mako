// Adapted from Rare UI https://rareui.com — Copyright (c) 2026 Swami Malode. See LICENSE.rare-ui.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { animate, motion, useReducedMotion, type Transition, type Variants } from 'motion/react'
import type { WorkspacePicker } from '../../design-reference/library/react/Composer'
import '../../design-reference/library/react/composer.css'
import './chat.css'
import { Button } from "@ui-sdk/react/button"
import { ModelPicker } from './model-picker'

const MAX_WORDS = 80

const SWAP: Transition = { type: 'spring', duration: 0.45, bounce: 0.15 }
const INSTANT: Transition = { duration: 0 }
const LIFT = [0.32, 0.72, 0, 1] as const
// the words rise toward the thread above the box, where the sent message lands
const RISE = 32
const iconVariants: Variants = {
    enter: { scale: 0.4, opacity: 0, filter: 'blur(4px)' },
    center: { scale: 1, opacity: 1, filter: 'blur(0px)' },
    exit: { scale: 0.4, opacity: 0, filter: 'blur(4px)' },
}

type Ghost = { id: number; text: string; scroll: number; width: number; height: number }

type Props = {
    editor: ReactNode
    tools: ReactNode
    picker: WorkspacePicker
    sendId?: string
    sendDisabled: boolean
    textarea: HTMLTextAreaElement
}

// The workspace owns the textarea, IME events, eligibility and recovery.
// Effort is fixed by the model, so the send button only submits the form.
export function PromptBox({ editor, tools, picker, sendId, sendDisabled, textarea }: Props) {
    const reduced = useReducedMotion()
    const [ghost, setGhost] = useState<Ghost | null>(null)
    const ghostRef = useRef<HTMLDivElement>(null)
    const iconRef = useRef<SVGSVGElement>(null)
    useLayoutEffect(() => {
        const form = textarea.form
        if (!form || reduced || sendDisabled) return
        const submit = () => {
            if (!textarea.value.trim()) return
            setGhost({ id: performance.now(), text: textarea.value, scroll: textarea.scrollTop,
                width: textarea.clientWidth, height: textarea.clientHeight })
        }
        form.addEventListener('submit', submit, true)
        return () => form.removeEventListener('submit', submit, true)
    }, [textarea, reduced, sendDisabled])
    useLayoutEffect(() => {
        const layer = ghostRef.current
        if (!ghost || !layer) {
            return
        }
        let cancelled = false
        const view = layer.getBoundingClientRect()
        const words = Array.from(layer.querySelectorAll<HTMLElement>('[data-word]')).filter((word) => {
            const box = word.getBoundingClientRect()
            const seen = box.bottom > view.top + RISE && box.top < view.bottom
            if (!seen) {
                word.style.visibility = 'hidden'
            }
            return seen
        })
        // the whole flight stays under half a second however long the prompt is
        const step = Math.min(0.03, 0.3 / Math.max(words.length, 1))
        const flights = words.length
            ? words.map((word, i) =>
                  animate(
                      word,
                      { y: -RISE, opacity: 0, filter: 'blur(4px)' },
                      { duration: 0.4, delay: i * step, ease: LIFT },
                  ),
              )
            : [animate(layer.firstElementChild ?? layer, { y: -8, opacity: 0, filter: 'blur(4px)' }, { duration: 0.35, ease: LIFT })]

        Promise.all(flights).then(() => {
            if (cancelled) {
                return
            }
            setGhost(null)
            if (iconRef.current) {
                animate(iconRef.current, { scale: [1, 1.25, 1] }, { duration: 0.35, ease: 'easeOut' })
            }
        })
        return () => {
            cancelled = true
            flights.forEach((flight) => flight.stop())
        }
    }, [ghost])

    const tokens = ghost?.text.split(/(\s+)/) ?? []
    const flyWords = tokens.filter(token => token.trim()).length <= MAX_WORDS
    return <div className="mp-surface mp-composer flex flex-col gap-3" data-cloud="composer" data-slot="prompt-box">
            <div className="rare-field">
                {editor}
                {ghost && (
                    // clipped to what the textarea showed, plus headroom above for the rise
                    <div
                        key={ghost.id}
                        ref={ghostRef}
                        aria-hidden
                        className="rare-flight"
                        style={{
                            top: 0 - (flyWords ? RISE : 0),
                            height: ghost.height + (flyWords ? RISE : 0),
                            paddingTop: flyWords ? RISE : 0,
                        }}
                    >
                        <div
                            className="rare-copy"
                            style={{ marginTop: -ghost.scroll, width: ghost.width || undefined }}
                        >
                            {flyWords
                                ? tokens.map((token, i) =>
                                      token.trim() ? (
                                          <span key={i} data-word >
                                              {token}
                                          </span>
                                      ) : (
                                          token
                                      ),
                                  )
                                : ghost.text}
                        </div>
                    </div>
                )}
            </div>

            <div className="mp-tools flex items-center gap-2" data-slot="prompt-box-actions">
                {tools}
                <ModelPicker picker={picker} />
                <Button data-agent-confirm="Send this message using the selected mode" id={sendId} aria-label="Send message" type="submit"
                    disabled={sendDisabled} className="rare-send"
                    onMouseDown={event => event.preventDefault()}>
                    <motion.svg ref={iconRef} width={19} height={19} viewBox="0 0 24 24"
                        initial={false} animate="center" variants={iconVariants}
                        transition={reduced ? INSTANT : SWAP}>
                        <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" fill="none" stroke="currentColor"
                            strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" />
                    </motion.svg>
                </Button>
            </div>
        </div>
}
