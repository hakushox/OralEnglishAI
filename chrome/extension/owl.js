(() => {
// 浮窗专用小画布，复用动作原型。页面隐藏时停止绘制。
globalThis.mountReadingOwl = function(icon,grip,s) {
 const c=icon.getContext('2d'), dark=true, PI=Math.PI,sin=Math.sin,cos=Math.cos;
function path(d,f,stroke,width=1){let p=new Path2D(d);if(f){c.fillStyle=f;c.fill(p)}if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke(p)}return p}
function oval(x,y,w,h,f){c.beginPath();c.ellipse(x,y,w,h,0,0,2*PI);if(f){c.fillStyle=f;c.fill()}}
function grad(y,z,...colors){let g=c.createLinearGradient(0,y,0,z);colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));return g}
function group(x,y,r,w,h,f){c.save();c.translate(x,y);c.rotate(r);c.scale(w,h);f();c.restore()}
function owl(k,t,small){
 const step=(a,b)=>{let x=Math.max(0,Math.min(1,(t-a)/(b-a)));return x*x*(3-2*x)};
 const pulse=(a,b,d,e)=>step(a,b)-step(d,e);
 const blink=(...times)=>Math.max(...times.map(a=>pulse(a,a+.094,a+.135,a+.26)));
 const wave=sin(t*PI/2),breath=wave*1.9;
 let yaw=0,tilt=0,x=0,y=0,shut=0,lean=0,jump=0,flap=0,rub=0,focus=0,read=0,turn=0,snooze=0,wide=0;
 if(k===0){
  const left=pulse(.7,1.19,2.2,2.58),right=pulse(2.3,2.8,3.65,4.25),peek=pulse(4.3,4.83,6.72,7.45);
  yaw=-left+right*.94; x=-pulse(.45,.65,2,2.28)+pulse(2.04,2.24,3.55,3.77)-.32*pulse(8.92,9.2,10,10.22);
  tilt=-.09*left+.08*right+.355*pulse(5.02,5.55,6.64,7.28)-.055*pulse(7.1,7.37,7.4,7.8)-.16*pulse(9.07,9.6,10,10.65);
  lean=peek;focus=peek; y=-.48*peek+.44*pulse(8.81,9.16,10,10.44);
  shut=blink(.14,2.25,4.01,6.24,8.52,10.82,11.16);
  flap=.15*peek;
 }else if(k===1||k===4){
  read=1-pulse(3.76,4.32,5.69,6.34)-pulse(9.84,10.26,10.93,11.48);
  const sweep=(a,b)=>-pulse(a,a+.13,a+.16,b)+pulse(a+.16,b,b+.04,b+.2);
  x=.81*(sweep(.21,1.62)+sweep(1.79,3.46)+sweep(6.36,7.88)+sweep(8.05,9.6));
  y=read*.83-.22; yaw=.42*x;tilt=x*.07-.15*pulse(4.18,4.62,5.61,6);
  shut=blink(1.65,3.77,5.98,7.92,10.03,11.14);turn=step(4.51,5.44);
  focus=.27*(1-read);
 }else if(k===3){
  x=.6*sin(t*PI/3);yaw=.45*x;tilt=.11*x;focus=.7;
  y=.32*cos(t*PI/2);shut=blink(2.72,5.4,8.66,11.33);
 }else{
  snooze=pulse(1.2,3.58,6.22,6.52);
  const dip=pulse(5.8,6.2,6.27,6.5),startle=pulse(6.25,6.53,6.56,6.98);
  jump=11*startle; wide=pulse(6.22,6.43,7.21,7.83);
  tilt=-.21*snooze+.08*startle+.12*pulse(8.12,8.46,9.53,10.13);
  y=.5*snooze-.58*wide; x=.41*pulse(10,10.4,10.85,11.37);
  shut=Math.max(blink(.63,7.04,7.38,10.53),.74*pulse(1.3,2,2.12,2.52),pulse(2.45,3.32,6.25,6.42),.92*pulse(8.2,8.49,9.28,9.8));
  flap=startle*1.17;rub=pulse(7.86,8.35,9.52,10.03);
  read=.89*snooze+dip*.53-.45*startle+.17*pulse(6.83,7.02,7.05,7.38);
 }
 oval(0,89,56-jump*.8,6,dark?'#0004':'#75432320');
 group(0,-jump,0,1,1,()=>{
 for(let s of [-1,1])group(s*22,83,0,s,1,()=>{
   oval(0,0,13,6,'#e88029');for(let i=-1;i<=1;i++)oval(i*7,2,4.4,5,'#ffb648')
 });
 const wing=(s,angle)=>group(s*42,21,-s*angle,s,1,()=>{
 path('M-5 -6 C14 -10 28 16 11 48 Q7 55 1 47 C-6 39 -16 5 -5 -6Z',grad(-6,50,'#bc3920','#852126'));
 path('M3 12 Q15 20 9 37 Q7 25 3 12','#d05229')});
 group(0,82,0,1-wave*.012,1+.027*wave-.09*snooze,()=>{
 path('M-48 -71 Q-71 -2 -16 1 Q0 4 16 1 Q71 -2 48 -71 Q0 -110 -48 -71',grad(-68,1,'#ab2f1a','#ef5a25','#e44316'));
 oval(0,-32,36,32,grad(-65,0,'#f46b28','#ff9d45'));
 if(!small)for(let [a,b] of [[-12,-32],[12,-32],[0,-19]])group(a,b,0,1,1,()=>path('M-7 -2 Q0 3 7 -2 Q1 10 -7 -2','#ffbf6e'));
 });
 for(let s of [-1,1])if(!(s===1&&rub>.01))wing(s,.06+flap+.018*wave);
 group(yaw*6,-23-breath+read*11-focus*5,tilt,1+lean*.09,1+lean*.09,()=>{
 const mask=path('M-59 -15 Q-60 -30 -66 -50 Q-67 -56 -61 -53 L-36 -43 Q0 -58 36 -43 L61 -53 Q67 -56 66 -50 Q60 -30 59 -15 C79 28 41 51 0 50 C-41 51 -79 28 -59 -15Z',grad(-55,50,'#ff772b','#ed4818','#c43318'));
 c.clip(mask);
 for(let s of [-1,1])group(0,0,0,s,1,()=>path('M41 -39 L60 -46 L55 -24Z','#bd361f'));
 group(8*yaw,read*4,0,1-.04*Math.abs(yaw),1,()=>{
 path('M0 -15 C-29 -49 -63 -23 -54 8 Q-50 28 -24 33 Q-9 36 0 44 Q9 36 24 33 Q50 28 54 8 C63 -23 29 -49 0 -15Z',grad(-31,42,'#ffe3ac','#ffc578'));
 for(let s of [-1,1])group(s*25,2,0,1+.055*wide,1+.055*wide,()=>{
   c.save();oval(0,0,21.5,22,'#fff9e8');c.clip();
   const px=-s*2+8*x,py=1+8*y;
   oval(px,py,12.5+focus*1.6-wide*2,14+focus*1.5-wide*2,'#2b2027');
   oval(px-4,py-5,3.8,4,'white');if(!small)oval(px+4,py+4,1.45,1.45,'#ffdaa2');
   let v=-27+shut*33;
   path('M-26 -29H26V'+v+' Q0 '+(v+8-16*shut)+' -26 '+v+'Z','#ffcf89');
   path('M-25 26H25V'+(30-24*shut)+' Q0 '+(30-32*shut)+' -25 '+(30-24*shut)+'Z','#ffcf89');
   if(shut>.52)path('M-17 '+v+' Q0 '+(v+8-16*shut)+' 17 '+v,null,'#50232a',3);
   c.restore();
 });
 path('M-8 13 Q0 5 8 13 Q7 18 0 25 Q-7 18 -8 13','#6d2430');
 path('M-7 13 Q0 5 7 13 L0 17Z','#b23c26');
 });
 });
 if(rub>.01) wing(1,-rub*(2.74+.15*sin(t*15)));
 if(k===1||k===4)group(0,52-breath*.4,0,1,1,()=>{
 for(let s of [-1,1])group(0,0,0,s,1,()=>{
 path('M0 -5 Q20 -18 48 -12L43 23Q20 19 0 30Z','#205b52');
 path('M0 -8 Q20 -21 44 -15L39 16Q18 14 0 24Z',grad(-21,23,'#fff4c9','#ead7a6'));
 path('M0 -5 L0 27',null,'#ae8558',1.7);
 if(!small)for(let j=0;j<3;j++)path('M8 '+(-5+j*8)+' Q23 '+(-12+j*8)+' 34 '+(-9+j*8),null,'#bb975d',1.65);
 oval(45,3,9,14,'#b9371c');
 });
 if(turn>0&&turn<1)group(0,0,0,cos(turn*PI),1,()=>path('M0 -8 Q24 '+(-21-31*sin(turn*PI))+' 43 -16 L37 17 Q15 12 0 24Z','#fff6cd'));
 });
 // 镜片跟随视线移动，双模式下向书页倾斜。
 if(k===3||k===4)group(27+10*x,-20-breath+read*14+5*y,-.12+.12*wave,1,1,()=>{
   c.lineCap='round';
   path('M21 22L45 55',null,'#332e3a',17);
   path('M21 22L45 55',null,'#ffbd51',10);
   oval(40,47,11,10,'#c84b24');
   oval(0,0,35,35);c.strokeStyle='#193343';c.lineWidth=6;c.stroke();
   oval(0,0,29,29,'#77e5fa38');c.strokeStyle='#77e5fa';c.lineWidth=7;c.stroke();
   path('M-17 -9 Q-12 -21 1 -21',null,'#fff',4);
 });
 });
}

 icon.width=icon.height=96;
 icon.style.cssText='width:34px;height:34px;pointer-events:none';
 const motion=matchMedia('(prefers-reduced-motion: reduce)');
 let last=performance.now(), start=last, state=0, timer;
 const opt={signal:s.events.signal,passive:true};
 function draw(force=false){
   const now=performance.now();
   const next=s.pick ? (s.paused?3:4) : !s.paused ? 1 : !motion.matches&&now-last>50000 ? 2 : 0;
   // 批次进度不会改变姿势，避免重复绘制。
   if(force===false && next===state && icon.dataset.pose && !document.hidden) return;
   clearTimeout(timer);
   if(document.hidden || s.events.signal.aborted) return;
   icon.dataset.pose=['idle','read','sleep','inspect','study'][next];
   if(next!==state){state=next;start=now;}
   c.setTransform(.48,0,0,.48,48,46);
   c.clearRect(-100,-100,200,200);
   owl(state,motion.matches?0:((now-start)/1000)%12,true);
   if(!motion.matches){
     const delay=grip.matches(':hover') ? 80 : state===2 ? 1000 : state===0 ? 320 : 180;
     timer=setTimeout(()=>draw(true),delay);
   }
 }
 function awake(){last=performance.now();if(state===2)draw();}
 window.addEventListener('pointermove',awake,opt);
 window.addEventListener('keydown',awake,opt);
 window.addEventListener('scroll',awake,opt);
 grip.addEventListener('pointerenter',()=>{awake();draw(true);},opt);
 document.addEventListener('visibilitychange',draw,opt);
 motion.addEventListener('change',draw,opt);
 s.events.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
 s.refreshOwl=draw;
 draw();
};
})();
