// The plot uses CSS pixels. The backing store is scaled separately for retina screens.
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
function surface(canvas){
 const w=canvas.clientWidth,h=canvas.clientHeight,d=Math.min(2,window.devicePixelRatio||1);
 canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);
 const c=canvas.getContext('2d');c.scale(d,d);
 c.lineWidth=1;c.font='11px Plex, monospace';c.textAlign='center';
 return {c,w,h,d};
}
function receiptBars(canvas,values,labels){
 const theme=getComputedStyle(document.documentElement);
 const {c,w,h}=surface(canvas);
 const max=Math.max(...values) || 1;
 const width=w/values.length, n=values.length;
 const bar=Math.min(46,width*.6);
 const points=[];
 const ink=theme.getPropertyValue("--coast-blue").trim();
 for(let i=0;i<n;i++){
  const x=(i+.5)*width;
  const height=values[i] ? Math.max(2,values[i]/max*(h-40)) : 2;
  const top=h-30-height;
  points.push([x,top]);
  c.fillStyle=values[i] ? ink : theme.getPropertyValue("--receipt-grid").trim();
  c.beginPath();
  c.roundRect(x-bar/2,top,bar,height, [Math.min(6,bar/2),Math.min(6,bar/2),0,0]);
  c.fill();
 }
 c.font="12px Geist,sans-serif";
 c.fillStyle=theme.getPropertyValue('--receipt-label').trim();
 c.textAlign="center";
 const steps=Math.max(1,Math.min(n-1,Math.floor(w/85)));
 for(let j=0;j<=steps;j++){
  const i=Math.round(j*(n-1)/steps);
  c.fillText(labels[i],clamp(points[i][0],22,w-22),h-7);
 }
 return points;
}

class ReceiptCanvas extends HTMLElement {
 observer=new ResizeObserver(()=>this.paint());
 onTheme=()=>this.paint();
 connectedCallback(){
  this.observer.observe(this);
  document.addEventListener("workspace:theme",this.onTheme);
 }
 disconnectedCallback(){
  this.observer.disconnect();
  document.removeEventListener("workspace:theme",this.onTheme);
 }
 paint(){
  if(!this.clientWidth||!this.values)return;
  this.points=receiptBars(this.firstChild,this.values,this.labels);
  this.mark(this.index);
 }
 mark(index){
  this.index=index;
  if(!this.points)return;
  const [x,y]=this.points[index];
  this.style.setProperty("--x",x+"px");
  this.style.setProperty("--y",y+"px");
 }
}
customElements.define("receipt-canvas",ReceiptCanvas);
