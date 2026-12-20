if(process.env.FIXTURE_NOW) {
  const now=Number(process.env.FIXTURE_NOW);
  if(!Number.isSafeInteger(now))throw Error("Invalid fixture clock");
  Date.now=()=>now;
}
