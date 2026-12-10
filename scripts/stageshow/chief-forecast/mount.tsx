import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Chart } from '../../kit/chart'
import { Count } from '../../kit/motion/Count'
import { useReducedMotion } from '../../kit/reduced-motion'
import './forecast.css'

type Forecast = {
  capacity: number
  receipts: number
  costs: number
  contribution: number
  monthly: number[]
  maximum: number
}

const dollars = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 })
const precise = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })
const wholeAmount = (cents: number) => dollars.format(cents / 100)
const preciseAmount = (cents: number) => precise.format(cents / 100)

function ForecastVisual({ forecast }: { forecast: Forecast }) {
  const reduced = useReducedMotion()
  const chart = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(300)
  const [revealed, setRevealed] = useState(false)
  useLayoutEffect(() => {
    const element = chart.current
    if (!element) return
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth)
    }
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element)
    const frame = requestAnimationFrame(() => setRevealed(true))
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  const visible = reduced || revealed
  return <div className="chief-forecast-display">
    <div className="chief-forecast-hero">
      <div className="chief-forecast-label">Potential 90-day receipts · illustrative</div>
      <div className="chief-forecast-amount">
        <span className="chief-forecast-currency">AUD</span>
        <Count value={visible ? forecast.receipts : 0} format={wholeAmount} duration={430} stagger={20} />
      </div>
      <div className="chief-forecast-label">With no sales: $0.</div>
    </div>
    <div className="chief-forecast-plot">
      <div className="chief-forecast-scale">{wholeAmount(forecast.maximum)} maximum scenario</div>
      <div className="chief-forecast-grid" ref={chart}>
        <Chart data={forecast.monthly} kind="bars" width={width} height={96} max={forecast.maximum} show={visible} />
      </div>
      <div className="chief-forecast-axis"><span>Day 30</span><span>Day 60</span><span>Day 90</span></div>
    </div>
    <div className="chief-forecast-breakdown">
      <div><span>Direct-cost allowance</span><strong><Count value={visible ? forecast.costs : 0} format={preciseAmount} duration={430} stagger={15} /></strong></div>
      <div><span>Potential contribution</span><strong><Count value={visible ? forecast.contribution : 0} format={preciseAmount} duration={430} stagger={15} /></strong></div>
    </div>
  </div>
}

export function mountForecast(element: HTMLElement): (forecast: Forecast) => void {
  const root = createRoot(element)
  return forecast => root.render(<ForecastVisual forecast={forecast} />)
}
