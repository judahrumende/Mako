import type { Act } from '../../kit/act'
import { Badge } from '../../kit/controls/Badge'
import { Button } from '../../kit/controls/Button'
import { Card } from '../../kit/parts/Card'
import { States } from '../../kit/motion/States'
import { Stage } from '../../kit/stage'
import { Text } from '../../kit/window'
import { archipelagoLook } from '../look'
import './walkthrough.css'

type Scene = { phase: 'draft' | 'link' | 'checking' | 'verified' }
const initial: Scene = { phase: 'draft' }
const poster: Scene = { phase: 'verified' }
const messages = {
  draft: 'Create a link for the agreed amount.',
  link: 'The customer pays on Westpac’s hosted page.',
  checking: 'Checking the transaction with OnlinePay…',
  verified: 'Exact AUD card payment verified. Bank settlement is separate.',
}

async function script(a: Act<Scene>) {
  await a.wait(800)
  a.mark('create')
  await a.click('create')
  a.put({ phase: 'link' })
  await a.wait(1900)
  a.mark('check')
  await a.click('check')
  a.put({ phase: 'checking' })
  await a.wait(1500)
  a.mark('verified')
  a.put({ phase: 'verified' })
  await a.wait(4500)
}

export default function OnlinePayWalkthrough({ compactWidth = 358 }: { compactWidth?: number }) {
  return <Stage<Scene> width={620} height={228} compact={{ below: 620, width: compactWidth, height: compactWidth < 300 ? 240 : 220 }}
    className="ap-checkout-stage" initial={initial} poster={poster} script={script} play="once"
    cursor={{ at: { x: 220, y: 210 } }} theme="light" fidelity="realistic" tokens={archipelagoLook}>
    {({ phase }, _, layout) => <Card className="ap-checkout-card" pad="medium" gap={12}>
        <div className="ap-checkout-heading">
          <Text className="ap-checkout-title">Example invoice</Text>
          <Badge>Test example</Badge>
        </div>
        <Text className="ap-checkout-amount">AUD $12.50</Text>
        <div className="ap-checkout-actions">
          <Button size="large" variant={phase === 'draft' ? 'primary' : 'secondary'}
            data-target={phase === 'draft' ? 'create' : undefined}>
            {layout === 'compact' ? 'Create link' : 'Create payment link'}
          </Button>
          <Button size="large" variant={phase === 'link' ? 'primary' : 'secondary'}
            data-target={phase === 'link' ? 'check' : undefined}>{layout === 'compact' ? 'Check' : 'Check payment'}</Button>
        </div>
        <div className="ap-checkout-result" data-verified={phase === 'verified' || undefined}>
          <States value={phase} align="start" states={messages} />
        </div>
    </Card>}
  </Stage>
}
