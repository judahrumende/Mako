import type { Act } from '../../kit/act'
import { Badge } from '../../kit/controls/Badge'
import { Button } from '../../kit/controls/Button'
import { Row } from '../../kit/parts/Row'
import { Stage } from '../../kit/stage'
import { Text, Window } from '../../kit/window'
import { archipelagoLook } from '../look'

type Scene = { phase: 'files' | 'ready' | 'working' | 'finished' }
const initial: Scene = { phase: 'files' }
const poster: Scene = { phase: 'finished' }
const labels = { files: 'Files', ready: 'Ready', working: 'Comparing', finished: 'Finished' }

async function script(a: Act<Scene>) {
  await a.wait(700)
  a.mark('files')
  await a.click('files')
  a.put({ phase: 'ready' })
  await a.wait(950)
  a.mark('start')
  await a.click('start')
  a.put({ phase: 'working' })
  a.mark('working')
  await a.move({ x: 226, y: 178 })
  await a.wait(1350)
  a.put({ phase: 'finished' })
  a.mark('result')
  await a.wait(5000)
}

export default function JobWalkthrough({ compactWidth = 358 }: { compactWidth?: number }) {
  return (
    <Stage width={780} height={364} compact={{ below: 780, width: compactWidth, height: 334 }}
      initial={initial} poster={poster} script={script} play="once" theme="light" fidelity="realistic"
      cursor={{ at: { x: 226, y: 178 } }}
      className="aj"
      tokens={archipelagoLook}>
      {({ phase }, _, layout) => {
        const picking = phase === 'files' || phase === 'ready'
        const content = (
          <div className="aj-body">
            <header>
              <Text className="aj-title">Compare two example files</Text>
              <Text className="aj-file-caption">March and April supplier prices · USD</Text>
            </header>
            <Row className="aj-row" pad={8} title={<Text className="aj-step-label">{phase === 'files' ? '1 of 3 · Pick files' : phase === 'finished' ? '3 of 3 · See results' : '2 of 3 · Compare'}</Text>}
              meta={<Badge className="aj-status" tone={phase === 'finished' ? 'success' : phase === 'working' ? 'warning' : 'neutral'} dot>{labels[phase]}</Badge>} />
            <Button size="large" className="aj-action" variant={phase === 'files' || phase === 'ready' ? 'primary' : 'secondary'}
              data-target={phase === 'files' ? 'files' : phase === 'ready' ? 'start' : undefined}>
              <Text className="aj-action-label">{phase === 'files' ? 'Use these files' : 'Compare prices'}</Text>
            </Button>
            <section className="aj-result" data-open={phase === 'finished' || undefined}>
              <Text className="aj-result-title">{picking ? 'Example files' : 'What changed'}</Text>
              <div className="aj-report">
                <div className="aj-report-placeholder">
                  <Text className="aj-file-caption aj-placeholder-line">{picking ? 'supplier-march.csv' : 'Comparing the two files…'}</Text>
                  <Text className="aj-file-caption aj-placeholder-line">{picking ? 'supplier-april.csv' : ''}</Text>
                </div>
                <div className="aj-differences">
                  <Text className="aj-summary">1 price change · 1 added · 1 missing</Text>
                  <ul className="aj-change-rows">
                  <li><Text>ABC-1</Text><Text>$10.00 → $12.50</Text><Text>+$2.50</Text></li>
                  <li><Text>RETIRED</Text><Text>Missing</Text></li>
                  <li><Text>NEW</Text><Text>Added at $9.00</Text></li>
                  </ul>
                </div>
              </div>
            </section>
          </div>
        )
        return layout === 'compact' ? content : (
          <Window className="aj-window" chrome="hairline" url="Archipelago / Work">
            <div className="aj-desktop-shell">
              <div className="aj-rail">
                {['home', 'activity', 'work'].map(name => (
                  <span key={name} data-current={name === 'work' || undefined}>
                    <svg viewBox="0 0 24 24"><use href={`/workspace-icons.svg#${name}`} /></svg>
                  </span>
                ))}
              </div>
              {content}
            </div>
          </Window>
        )
      }}
    </Stage>
  )
}
