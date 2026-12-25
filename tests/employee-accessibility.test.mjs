import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const auth = readFileSync(new URL("../components/auth/auth-shell.tsx", import.meta.url), "utf8");
const rgb = (hex) => hex.replace(/^#/, "").match(/.{2}/g).map(value => parseInt(value,16)/255);
const luminance = (hex) => rgb(hex).map(value => value <= .04045 ? value / 12.92 : ((value+.055)/1.055)**2.4).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
const contrast = (a,b) => { const values=[luminance(a),luminance(b)].sort((a,b)=>b-a); return (values[0]+.05)/(values[1]+.05); };
const color = (block,token) => block.match(new RegExp(`--${token}:\\s*(#[0-9a-f]{6});`,"i"))?.[1];
const light=css.match(/^:root \{([\s\S]*?)^\}/m)[1];
const dark=css.match(/^\.dark \{([\s\S]*?)^\}/m)[1];
const check=(a,b)=>assert.ok(contrast(a,b)>=4.5,`${a} vs ${b}: ${contrast(a,b).toFixed(2)}`);

test("employee light-mode functional colors clear AA even on prior low-contrast surfaces",()=>{
  for(const bg of ["#ffffff","#dddde1","#f6f6f7"])check(color(light,"muted-foreground"),bg);
  for(const bg of ["#ffffff","#f5f9fe","#e6f1fc"])check(color(light,"primary"),bg);
  check("#ffffff",color(light,"primary"));check(color(light,"destructive"),"#ffffff");
});
test("employee dark functional colors and filled control foregrounds clear AA",()=>{
  for(const bg of ["#000000","#222224","#29292c"])for(const token of ["muted-foreground","primary","destructive"])check(color(dark,token),bg);
  check(color(dark,"primary-foreground"),color(dark,"primary"));check(color(dark,"destructive-foreground"),color(dark,"destructive"));
});
test("fixed light auth card explicitly keeps readable native fields and placeholders under either OS theme",()=>{
  const fg = css.match(/\[data-employee-auth\] :where\(input, textarea\)::placeholder \{ color: (#[0-9a-f]{6}); opacity: 1;/i)[1];
  for(const bg of ["#fcfdff","#f8fafc","#ffffff"]) check(fg,bg);
  assert.match(css,/\[data-employee-auth\] \{ color-scheme: light; \}/);assert.ok(auth.includes(`text-[${fg}]`));
});
