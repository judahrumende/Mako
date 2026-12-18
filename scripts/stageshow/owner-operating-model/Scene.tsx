import type { Act } from "../../kit/act";
import { Stage } from "../../kit/stage";
import { Row } from "../../kit/parts/Row";
import { Badge } from "../../kit/controls/Badge";
import { Text, Window } from "../../kit/window";
import { Roll } from "../../kit/motion/Roll";
import { archipelagoLook } from "../look";

type Scene = { phase: number };
const steps = [
  { title: "Starting funds", detail: "Budget allocated", icon: "finance" },
  { title: "Chief of Staff", detail: "Opportunity assessed", image: "coral" },
  { title: "Approved Worker", detail: "Work verified", image: "review" },
  { title: "Bank settlement", detail: "Receipt confirmed", icon: "check" },
];

async function script(a: Act<Scene>) {
  a.mark("investment");
  await a.wait(1_200);
  a.put({ phase: 1 });
  a.mark("chief");
  await a.wait(2_200);
  a.put({ phase: 2 });
  a.mark("worker");
  await a.wait(2_500);
  a.put({ phase: 3 });
  a.mark("settlement");
  await a.wait(2_200);
  a.put({ phase: 4 });
  a.mark("receipt");
  await a.wait(3_000);
}

export default function OperatingModel({ compactWidth }: { compactWidth: number }) {
  return <Stage<Scene> width={560} height={302} compact={{ below: 560, width: compactWidth, height: 372 }}
    initial={{ phase: 0 }} poster={{ phase: 4 }} play="once" script={script}
    className="owner-model-scene" tokens={archipelagoLook} fidelity="realistic">
    {({ phase }, _, layout) => {
      const content = <div className="owner-model-body">
        <div className="owner-model-title"><Text>Example business cycle</Text></div>
        <div className="owner-model-grid">
          <div className="owner-model-steps">
            {steps.map((step, index) => <Row key={step.title} className="owner-model-step" pad={8}
              lead={step.image
                ? <img className="owner-model-mark" src={`/design-system/assets/${step.image}.png`} alt="" />
                : <span className="owner-model-mark"><svg viewBox="0 0 24 24"><use href={`/workspace-icons.svg#${step.icon}`} /></svg></span>}
              title={<Text>{step.title}</Text>}
              subtitle={<Text>{step.detail}</Text>}
              meta={<span className="owner-model-state" data-state={index < phase ? "complete" : index === phase ? "active" : "waiting"}>
                <Roll align="end" variant="fade">{index < phase ? "Done" : index === phase ? "Working" : "Next"}</Roll>
              </span>} />)}
          </div>
          <div className="owner-model-receipt" data-confirmed={phase === 4}>
            <Text className="owner-model-receipt-label">Example receipt</Text>
            <div className="owner-model-total"><span>AUD</span><Roll>{phase === 4 ? "299" : "0"}</Roll></div>
            <Badge tone={phase === 4 ? "success" : "neutral"} dot>
              <Roll variant="fade">{phase === 4 ? "Bank confirmed" : "Awaiting settlement"}</Roll>
            </Badge>
          </div>
        </div>
      </div>;
      return layout === "compact" ? content :
        <Window className="owner-model-window" chrome="hairline" url="Archipelago / Example">{content}</Window>;
    }}
  </Stage>;
}
