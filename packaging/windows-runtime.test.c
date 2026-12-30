// Exercise the shipped JavaScript on the same engine without a Windows desktop.
// Run after building windows, using the QuickJS sources in build/.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "quickjs.h"
#include "controller.h"

static void check(JSContext *ctx, JSValue value) {
    if (JS_IsException(value)) {
        JSValue exception = JS_GetException(ctx);
        fprintf(stderr, "%s\n", JS_ToCString(ctx, exception));
        exit(1);
    }
    JS_FreeValue(ctx, value);
}

static void run(JSContext *ctx, const char *src) {
    check(ctx,JS_Eval(ctx,src,strlen(src),"test.js",JS_EVAL_TYPE_GLOBAL));
    JSContext *job;
    int n;
    do { n = JS_ExecutePendingJob(JS_GetRuntime(ctx), &job); } while(n > 0);
    if (n < 0) check(job,JS_EXCEPTION);
}

int main(void) {
    JSRuntime *rt = JS_NewRuntime();
    JSContext *ctx = JS_NewContext(rt);
    run(ctx,
        "const sent=[], modes=[], requests=[]; let disk=null, clock=10000000; Date.now=()=>clock;"
        "const hostDigest=s=>'digest-'+JSON.parse(s)[0]+'-'+JSON.parse(s)[3], hostLoadCache=()=>disk, hostSaveCache=s=>disk=s;"
        "const hostWrite=s=>sent.push(JSON.parse(s.slice(0,-1)));"
        "const hostStatus=s=>modes.push(s);"
        "const hostEnv=()=>undefined;"
        "const hostGet=(...args)=>{requests.push(args);return true};"
        "let globalDefault='';const hostConfig=()=> globalDefault+'[model_providers.OpenAI]\\nbase_url=\"https://other.example/v1\"\\nexperimental_bearer_token=\"other-only\"\\n[model_providers.demo]\\nbase_url=\"https://relay.example/team/api\"\\nexperimental_bearer_token=\"test-only\"';"
        "const assert=(v,msg)=>{if(!v)throw Error(msg)};"
        "function send(data){dispatch(0,JSON.stringify({sessionId:'s',...data})+'\\0')}"
        "function ack(method,result={}){const m=sent.shift();assert(m?.method===method,'expected '+method);send({id:m.id,result});}"
        "function lookup(model,provider='demo'){send({method:'Runtime.bindingCalled',params:{executionContextId:42,name:'__requestRelayPredictionConfig',payload:JSON.stringify({provider,id:'a'.repeat(36),threadId:'b'.repeat(36),model})}});}");
    run(ctx,controller);
    run(ctx,"ack('Target.setDiscoverTargets');send({method:'Target.targetCreated',params:{targetInfo:{type:'page',targetId:'p',url:'app://-/index.html'}}});");
    run(ctx,"ack('Target.attachToTarget',{sessionId:'s'});");
    run(ctx,"ack('Page.enable');");
    run(ctx,"send({method:'Runtime.executionContextCreated',params:{context:{id:42,origin:'app://-',auxData:{isDefault:true,frameId:'p'}}}});ack('Runtime.enable');");
    run(ctx,"ack('Runtime.addBinding');");
    run(ctx,"assert(sent[0].params.expression.includes('at most 240 characters'),'missing fallback');ack('Runtime.evaluate',{result:{value:'ready'}});");
    run(ctx,"assert(modes.join(',')==='ready' && requests.length===0,'unexpected network request on startup');");
    run(ctx,"lookup('demo');assert(requests[0][1]==='https://relay.example/team/api/predictions/config?model=demo' && requests[0][2]==='test-only','configuration request');"
            "dispatch(requests.shift()[0],JSON.stringify({is_enabled:true,prompt:'预测',prediction_reasoning_effort:'high',catch_up_sample_rate:0.5}),200);");
    run(ctx,"const e=sent[0].params.expression;assert(e.includes('预测') && e.includes('high') && e.includes('catchUpRate') && e.includes('0.5') && !e.includes('test-only'),'dynamic delivery');ack('Runtime.evaluate');"
            "assert(!disk.includes('test-only'),'key on disk');lookup('demo');assert(requests.length===0,'cache miss');");
    run(ctx,"ack('Runtime.evaluate');lookup('offline');dispatch(requests.shift()[0],'',0);");
    run(ctx,"assert(sent[0].params.expression.includes('null'),'fallback');ack('Runtime.evaluate');lookup('blocked');dispatch(requests.shift()[0],JSON.stringify({is_enabled:false}),200);");
    run(ctx,"assert(modes.join(',')==='ready,enhanced,enhanced,fallback,disabled','unexpected status '+modes);ack('Runtime.evaluate');");
    run(ctx,"lookup('missing');dispatch(requests.shift()[0],'',404);");
    run(ctx,"ack('Runtime.evaluate');clock+=86399999;lookup('missing');assert(!requests.length,'early 404 retry');");
    run(ctx,"ack('Runtime.evaluate');clock++;lookup('missing');assert(requests.length===1,'404 expired');dispatch(requests.shift()[0],'',503);");
    run(ctx,"ack('Runtime.evaluate');clock+=899999;lookup('missing');assert(!requests.length,'early network retry');");
    run(ctx,"ack('Runtime.evaluate');clock++;lookup('missing');assert(requests.length===1,'retry expired');dispatch(requests.shift()[0],'',0);");
    run(ctx,"ack('Runtime.evaluate');");
    run(ctx,"globalDefault='model_provider=\"demo\"\\n';lookup('missing','OpenAI');"
            "assert(requests.length===1 && requests[0][1]==='https://other.example/v1/predictions/config?model=missing' && requests[0][2]==='other-only','provider isolation');"
            "dispatch(requests.shift()[0],JSON.stringify({is_enabled:true,prompt:'other'}),200);");
    run(ctx,"ack('Runtime.evaluate');lookup('missing','openai');");
    run(ctx,"assert(!requests.length && sent[0].params.expression.includes('null'),'no provider guessing');ack('Runtime.evaluate');");
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    puts("QuickJS desktop handshake, custom provider, enhanced, fallback and disabled paths passed");
}
