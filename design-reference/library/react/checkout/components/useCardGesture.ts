import {
  animate,
  type MotionValue,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import { type PointerEvent, type RefObject, useEffect, useRef } from "react";

type Point = { x: number; y: number };
type Grab = {
  id: number;
  start: Point;
  offset: Point;
  reader: Point;
  last: Point;
  time: number;
  velocity: Point;
  moved: boolean;
  caught: boolean;
};

const still = { x: 0, y: 0 };
const spring = { type: "spring", stiffness: 420, damping: 34 } as const;

export function useCardGesture({
  front,
  reviewing,
  target,
  proximity,
  onPresent,
  onSwipe,
}: {
  front: boolean;
  reviewing: boolean;
  target: RefObject<HTMLDivElement | null>;
  proximity: MotionValue<number>;
  onPresent: (tap: boolean) => void;
  onSwipe: (direction: 1 | -1) => void;
}) {
  const reduced = useReducedMotion();
  const base = useRef<HTMLDivElement>(null);
  const grab = useRef<Grab | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const lift = useMotionValue(0);
  const rotate = useMotionValue(0);
  const origin = useMotionValue("50% 50%");
  const scale = useTransform(lift, [0, 1], [1, reduced ? 1 : 1.025]);
  const shadow = useTransform(lift, [0, 1], [0.2, 1]);
  const lightX = useTransform(x, [-160, 160], [0, 1]);
  const lightY = useTransform(y, [-240, 240], [0, 1]);

  function settle(destination: Point, velocity: Point, near: number) {
    if (reduced) {
      x.jump(destination.x);
      y.jump(destination.y);
      lift.jump(0);
      rotate.jump(0);
      proximity.jump(near);
      return;
    }
    animate(x, destination.x, { ...spring, velocity: velocity.x });
    animate(y, destination.y, { ...spring, velocity: velocity.y });
    animate(lift, 0, spring);
    animate(rotate, 0, spring);
    animate(proximity, near, spring);
  }

  function readerOffset() {
    const from = base.current?.getBoundingClientRect();
    const to = target.current?.getBoundingClientRect();
    if (!from || !to) return;
    return {
      x: to.left - from.left + (to.width - from.width) / 2,
      y: to.top - from.top + (to.height - from.height) / 2,
    };
  }

  function present(velocity: Point, tap: boolean) {
    const reader = readerOffset();
    if (!reader) return;
    settle(reader, velocity, 1);
    onPresent(tap);
  }

  function cancel() {
    if (!grab.current) return;
    grab.current = null;
    settle(still, still, 0);
  }

  useEffect(() => {
    if (!front || reviewing) return;
    const interrupt = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== grab.current?.id) cancel();
    };
    window.addEventListener("pointerdown", interrupt, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerdown", interrupt, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [front, reviewing, reduced]);

  useEffect(() => {
    if (!front || !reviewing) return;
    let previous = readerOffset();
    const observer = new ResizeObserver(() => {
      const reader = readerOffset();
      if (!reader || (reader.y === previous?.y && reader.x === previous.x))
        return;
      previous = reader;
      settle(reader, still, 1);
    });
    if (base.current) observer.observe(base.current);
    return () => {
      observer.disconnect();
      settle(still, still, 0);
    };
  }, [front, reviewing]);

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (grab.current || !event.isPrimary || event.button !== 0) return;
    const button = event.currentTarget;
    button.setPointerCapture(event.pointerId);
    const reader = readerOffset();
    if (!reader) return;
    const caught = x.isAnimating() || y.isAnimating();
    x.stop();
    y.stop();
    rotate.stop();
    lift.stop();
    proximity.stop();
    const start = { x: event.clientX, y: event.clientY };
    grab.current = {
      id: event.pointerId,
      start,
      reader,
      offset: { x: x.get(), y: y.get() },
      last: start,
      time: event.timeStamp,
      velocity: still,
      moved: false,
      caught,
    };
    if (!caught) {
      const bounds = button.getBoundingClientRect();
      origin.set(`${start.x - bounds.left}px ${start.y - bounds.top}px`);
      if (!reduced)
        animate(lift, 1, { duration: 0.16, ease: [0.23, 1, 0.32, 1] });
    }
  }

  function track(event: PointerEvent<HTMLButtonElement>) {
    const held = grab.current;
    if (!held || event.pointerId !== held.id) return;
    const dx = event.clientX - held.start.x;
    const dy = event.clientY - held.start.y;
    held.moved ||= Math.hypot(dx, dy) > 5;
    const elapsed = event.timeStamp - held.time;
    if (
      elapsed > 0 &&
      (event.clientX !== held.last.x || event.clientY !== held.last.y)
    ) {
      const deltaX = event.clientX - held.last.x;
      const deltaY = event.clientY - held.last.y;
      const factor = Math.min(
        1000 / Math.max(8, elapsed),
        1800 / Math.hypot(deltaX, deltaY),
      );
      held.velocity = {
        x: deltaX * factor,
        y: deltaY * factor,
      };
      held.time = event.timeStamp;
      held.last = { x: event.clientX, y: event.clientY };
    }
    x.set(held.offset.x + dx);
    y.set(held.offset.y + dy);
    if (!reduced && !held.caught)
      rotate.set(3 * Math.tanh((dx - dy * 0.25) / 100));
    const distance = Math.hypot(
      x.get() - held.reader.x,
      y.get() - held.reader.y,
    );
    proximity.set(
      Math.max(0, 1 - distance / Math.hypot(held.reader.x, held.reader.y)),
    );
    return held;
  }

  function up(event: PointerEvent<HTMLButtonElement>) {
    const held = track(event);
    if (!held) return;
    grab.current = null;
    const dx = event.clientX - held.start.x;
    const dy = event.clientY - held.start.y;
    const v = event.timeStamp - held.time > 80 ? still : held.velocity;
    const horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
    const flick = Math.abs(dx) > 24 && dx * v.x > 0 && Math.abs(v.x) > 500;
    if (!held.moved && !held.caught) {
      present(still, true);
    } else if (horizontal && (Math.abs(dx) > 72 || flick)) {
      settle(still, v, 0);
      onSwipe(dx < 0 ? 1 : -1);
    } else if (
      -dy > Math.abs(dx) * 1.2 &&
      (dy < -56 || (dy < -24 && v.y < -500))
    ) {
      present(v, false);
    } else {
      settle(still, v, 0);
    }
  }

  function abort(event: PointerEvent<HTMLButtonElement>) {
    if (grab.current?.id === event.pointerId) cancel();
  }

  return {
    base,
    position: { x, y, touchAction: "none" },
    face: { scale, rotate, transformOrigin: origin },
    shadow,
    shine: reduced ? undefined : { x: lightX, y: lightY, glare: lift },
    handlers: {
      onPointerDown: down,
      onPointerMove: track,
      onPointerUp: up,
      onPointerCancel: abort,
      onLostPointerCapture: abort,
      onClick: (event: { detail: number }) => {
        if (event.detail === 0 && !grab.current) present(still, true);
      },
    },
  };
}
