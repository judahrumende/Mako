import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import OperatingModel from "./Scene";

function Illustration({ take }: { take: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => { if (node.clientWidth) setWidth(Math.min(560, Math.max(240, node.clientWidth))); };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => resize.disconnect();
  }, []);
  return <div className="owner-model-frame" ref={frame}><OperatingModel key={take} compactWidth={width} /></div>;
}

export function mountOperatingModel(element: HTMLElement) {
  const root = createRoot(element);
  let take = 0;
  const render = () => root.render(<Illustration take={take} />);
  render();
  return () => { take++; render(); };
}
