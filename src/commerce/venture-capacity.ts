// All admission paths use the same validated limit. A malformed explicit
// setting must not silently change the owner's configured capacity.
export function ventureCapacity():number{
  const raw=process.env.MAKO_VENTURE_CAPACITY;
  if(raw===undefined || raw==="")return 3000;
  if(!/^[1-9][0-9]{0,4}$/.test(raw))throw Error("Invalid MAKO_VENTURE_CAPACITY.");
  const capacity=Number(raw);
  if(capacity<1||capacity>10000)throw Error("MAKO_VENTURE_CAPACITY must be between 1 and 10000.");
  return capacity;
}
