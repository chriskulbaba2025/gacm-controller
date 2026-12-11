import assert from "node:assert/strict";
import { evaluateProgressGate, parseProgressEvent, ProgressWindow } from "./progress-guard.js";

const e = (event: unknown) => parseProgressEvent(JSON.stringify(event));
assert.equal(e({ type: "item.completed", item: { type: "file_change", status: "completed" } }).meaningful, true);
assert.equal(e({ type: "item.completed", item: { type: "file_change", status: "failed" } }).meaningful, false);
assert.equal(e({ type: "item.completed", item: { type: "command_execution", status: "completed", command: "npm run typecheck" } }).meaningful, true);
assert.equal(e({ type: "item.completed", item: { type: "command_execution", status: "completed", command: "node --test src/sample.test.js" } }).meaningful, true);
assert.equal(e({ type: "item.completed", item: { type: "command_execution", status: "in_progress", command: "npm test" } }).meaningful, false);
assert.equal(e({ type: "item.completed", item: { type: "command_execution", status: "completed", command: "cat README.md" } }).meaningful, false);
assert.equal(e({ type: "item.completed", item: { type: "agent_message", text: "I ran npm test" } }).meaningful, false);
assert.equal(parseProgressEvent("not-json").meaningful, false);
assert.equal(parseProgressEvent("{}").activity, false);
assert.equal(e({ type: "item.started", item: { type: "command_execution" } }).activity, true);
assert.deepEqual(e({ type: "turn.completed", usage: { input_tokens: 1250, cached_input_tokens: 1000, output_tokens: 300 } }).usage, { inputTokens: 1250, cachedInputTokens: 1000, outputTokens: 300 });
assert.equal(e({ type: "turn.completed", usage: { input_tokens: -1, output_tokens: 200 } }).usage, null);
assert.equal(evaluateProgressGate(59_000,59_000),null);
assert.equal(evaluateProgressGate(61_000,60_000),"NO_ACTIVITY");
assert.equal(evaluateProgressGate(151_000,15_000),"NO_MEANINGFUL_PROGRESS");
assert.equal(evaluateProgressGate(200_000,200_000),"NO_MEANINGFUL_PROGRESS");
const edit=e({type:"item.completed",item:{type:"file_change",status:"completed"}});
const activity=e({type:"item.updated",item:{type:"agent_message"}});
const w=new ProgressWindow(0);
w.observe(edit,10_000);
assert.equal(w.evaluate(69_999),null);
assert.equal(w.evaluate(70_000),"NO_ACTIVITY");
w.observe(activity,150_000);
assert.equal(w.evaluate(159_999),null);
assert.equal(w.evaluate(160_000),"NO_MEANINGFUL_PROGRESS");
const healthy=new ProgressWindow(0);
for(let t=30_000;t<=600_000;t+=30_000){
 healthy.observe(edit,t);
 assert.equal(healthy.evaluate(t+29_999),null);
}
assert.equal(healthy.firstMeaningfulAt,30_000);
assert.equal(healthy.lastMeaningfulAt,600_000);
assert.equal(healthy.evaluate(660_000),"NO_ACTIVITY");
console.log(JSON.stringify({pass:true,telemetry:true,rollingInactivity:true,rollingMeaningfulProgress:true,healthyLongRun:true,firstAndLastEvidence:true,providerCalls:0,childLaunches:0}));
