import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import JobWalkthrough from './Scene'

const container = document.getElementById('job-walkthrough')

function Walkthrough() {
  const [take, setTake] = useState(0)
  const [width, setWidth] = useState(358)
  const frame = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    const measure = () => setWidth(Math.min(779, Math.max(240, element.clientWidth)))
    const resize = new ResizeObserver(measure)
    measure()
    resize.observe(element)
    return () => resize.disconnect()
  }, [])

  return <>
    <div className="ws-stage-frame" ref={frame} aria-hidden="true">
      <JobWalkthrough key={take} compactWidth={width} />
    </div>
    <button type="button" className="button button-quiet" onClick={event => {
      event.currentTarget.focus({ preventScroll: true })
      setTake(count => count + 1)
    }}>
      Replay walkthrough
    </button>
  </>
}

if (container) createRoot(container).render(<Walkthrough />)
