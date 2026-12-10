import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import OnlinePayWalkthrough from './Scene'

function Walkthrough() {
  const [take, setTake] = useState(0)
  const [width, setWidth] = useState(358)
  const frame = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    const measure = () => setWidth(Math.min(619, Math.max(240, element.clientWidth)))
    const resize = new ResizeObserver(measure)
    measure()
    resize.observe(element)
    return () => resize.disconnect()
  }, [])
  return <>
    <div ref={frame} aria-hidden="true"><OnlinePayWalkthrough key={take} compactWidth={width} /></div>
    <button className="button button-quiet" type="button" onClick={() => setTake(count => count + 1)}>Replay checkout example</button>
  </>
}

const container = document.getElementById('onlinepay-walkthrough')
if (container) createRoot(container).render(<Walkthrough />)
