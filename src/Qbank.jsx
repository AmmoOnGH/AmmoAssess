import { useState, useEffect, useRef } from "react";

const BLOCK_MAX = 40;
const SECONDS_PER_QUESTION = 90;
const LETTERS = ["A","B","C","D","E"];

const CSS = `
.qb{max-width:980px;width:100%;margin:0 auto;padding:22px;display:flex;flex-direction:column;gap:14px}
.qb-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.qb-stat{padding:14px 16px}.qb-stat b{display:block;font-size:24px}.qb-stat span{font-size:11px;color:var(--muted)}
.qb-pad{padding:16px;display:flex;flex-direction:column;gap:12px}
.qb-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.qb-sys{display:grid;grid-template-columns:auto 1fr auto auto;gap:10px;align-items:center;font-size:13px}
.qb-stem{font-size:15px;line-height:1.65;white-space:pre-wrap}
.qb-stem img{max-width:100%}
.qb-stem table{border-collapse:collapse;margin:8px 0;white-space:normal}
.qb-stem td{border:1px solid var(--border);padding:4px 10px;font-size:13px}
.qb-opt{display:flex;gap:10px;text-align:left;padding:10px 12px;border:1.5px solid var(--border);border-radius:5px;background:#fff;color:var(--text);font:inherit;font-size:14px;cursor:pointer}
.qb-opt:disabled{cursor:default}
.qb-opt.sel{border-color:var(--teal);background:var(--ob)}
.qb-opt.right{border-color:var(--correct);background:var(--cb)}
.qb-opt.bad{border-color:var(--wrong);background:var(--wb)}
.qb-exp{font-size:14px;line-height:1.65;white-space:pre-wrap}
.qb-src{font-size:12px;color:var(--muted)}
.qb-tag{font-size:11px;font-weight:700;background:var(--al);color:#1a1200;border-radius:3px;padding:2px 8px}
`;

// Stems may contain markdown images and pipe tables.
function inline(text) {
  return text.split(/(!\[[^\]]*\]\([^)]+\))/).map((part,i)=>{
    const m=part.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    return m?<img key={i} alt={m[1]} src={m[2]}/>:part;
  });
}
function Stem({ text }) {
  const blocks=[];
  for (const line of String(text).split("\n")) {
    const table=line.trim().startsWith("|");
    const last=blocks[blocks.length-1];
    if(last&&last.table===table) last.lines.push(line); else blocks.push({table,lines:[line]});
  }
  return <div className="qb-stem">{blocks.map((b,i)=>b.table
    ? <table key={i}><tbody>{b.lines.filter(l=>!/^[\s|:-]+$/.test(l)).map((l,r)=>
        <tr key={r}>{l.trim().replace(/^\||\|$/g,"").split("|").map((c,j)=><td key={j}>{inline(c.trim())}</td>)}</tr>)}</tbody></table>
    : <div key={i}>{inline(b.lines.join("\n"))}</div>)}</div>;
}

const safeUrl = u => /^https?:\/\//i.test(u||"");

export default function Qbank({ api, shuffle, baseCss, onExit }) {
  const { sbFetch, sbFetchAll } = api;
  const [index,setIndex]=useState(null);      // [{id, system, extra}]
  const [history,setHistory]=useState({});    // question id -> latest attempt
  const [error,setError]=useState("");
  const [status,setStatus]=useState("unused");
  const [systems,setSystems]=useState([]);    // empty = all
  const [count,setCount]=useState("20");
  const [mode,setMode]=useState("tutor");
  const [scope,setScope]=useState("all");      // all | core | extra
  const [block,setBlock]=useState(null);      // {questions, mode, endsAt}
  const [pos,setPos]=useState(0);
  const [picked,setPicked]=useState({});      // id -> letter
  const [done,setDone]=useState({});          // id -> saved attempt
  const [review,setReview]=useState(false);
  const [timeLeft,setTimeLeft]=useState(0);
  const [busy,setBusy]=useState(false);
  const saving=useRef(false);

  async function load() {
    try {
      const [qs, attempts] = await Promise.all([
        sbFetchAll("qbank_questions?select=id,system:data->>system,extra:data->>extra&retired=eq.false&order=generated_on.asc,id.asc"),
        sbFetchAll("qbank_attempts?select=id,question_id,correct,flagged&order=answered_at.asc,id.asc"),
      ]);
      setIndex(qs.map(q=>({ id:q.id, system:q.system||"other", extra:q.extra||"" })));
      setHistory(Object.fromEntries(attempts.map(a=>[a.question_id,a])));
      setError("");
    } catch(e) { setError("Could not load the qbank: "+e.message); }
  }
  useEffect(()=>{ load(); },[]); // eslint-disable-line

  const matches = q => {
    if(systems.length&&!systems.includes(q.system)) return false;
    if(scope==="core"&&q.extra) return false;
    if(scope==="extra"&&!q.extra) return false;
    const h=history[q.id];
    if(status==="unused") return !h;
    if(status==="incorrect") return !!h&&!h.correct;
    if(status==="flagged") return !!h&&h.flagged;
    return true;
  };
  const pool=(index||[]).filter(matches);
  const size=Math.max(0,Math.min(Number(count)||0,BLOCK_MAX,pool.length));

  async function start() {
    setBusy(true);
    try {
      const ids=shuffle(pool).slice(0,size).map(q=>q.id);
      const rows=await sbFetch(`qbank_questions?select=id,data,generated_on&id=in.(${ids.join(",")})`);
      const questions=ids.map(id=>rows.find(r=>r.id===id)).filter(Boolean)
        .map(r=>({ ...r.data, id:r.id, generatedOn:r.generated_on }));
      const seconds=questions.length*SECONDS_PER_QUESTION;
      setBlock({ questions, mode, endsAt:Date.now()+seconds*1000 });
      setTimeLeft(seconds); setPos(0); setPicked({}); setDone({}); setReview(false); setError("");
    } catch(e) { setError("Could not start the block: "+e.message); }
    finally { setBusy(false); }
  }

  // Save attempts for the given questions, skipping unanswered or already saved ones.
  async function record(questions) {
    const rows=questions.filter(q=>picked[q.id]&&!done[q.id])
      .map(q=>({ question_id:q.id, chosen:picked[q.id], correct:picked[q.id]===q.answer, flagged:!!history[q.id]?.flagged }));
    if(!rows.length) return true;
    if(saving.current) return false;
    saving.current=true;
    try {
      const saved=await sbFetch("qbank_attempts",{ method:"POST", body:JSON.stringify(rows) });
      const byId=Object.fromEntries(saved.map(a=>[a.question_id,a]));
      setDone(d=>({...d,...byId})); setHistory(h=>({...h,...byId})); setError("");
      return true;
    } catch(e) { setError("Answer not saved: "+e.message); return false; }
    finally { saving.current=false; }
  }

  async function finishTimed() {
    if(await record(block.questions)) { setReview(true); setPos(0); }
  }

  const timing = !!block&&block.mode==="timed"&&!review;
  useEffect(()=>{
    if(!timing) return;
    const t=setInterval(()=>setTimeLeft(Math.max(0,Math.round((block.endsAt-Date.now())/1000))),500);
    return ()=>clearInterval(t);
  },[timing,block]);
  useEffect(()=>{ if(timing&&timeLeft===0) finishTimed(); },[timing,timeLeft]); // eslint-disable-line

  async function toggleFlag(q) {
    const a=history[q.id];
    try {
      const [saved]=await sbFetch(`qbank_attempts?id=eq.${a.id}`,{ method:"PATCH", body:JSON.stringify({ flagged:!a.flagged }) });
      setHistory(h=>({...h,[q.id]:saved}));
    } catch(e) { setError("Flag not saved: "+e.message); }
  }

  async function report(q) {
    const reason=window.prompt("What is wrong with this question? It will be removed until reviewed.");
    if(reason===null) return;
    try {
      // return=minimal: the report retires the question, so nothing is read back.
      await sbFetch("qbank_reports",{ method:"POST", headers:{ Prefer:"return=minimal" }, body:JSON.stringify({ question_id:q.id, reason }) });
      setIndex(list=>list.filter(x=>x.id!==q.id));
      const rest=block.questions.filter(x=>x.id!==q.id);
      if(!rest.length) setBlock(null);
      else { setBlock({...block,questions:rest}); setPos(p=>Math.min(p,rest.length-1)); }
    } catch(e) { setError("Report not sent: "+e.message); }
  }

  const shell = body => (
    <div className="ash">
      <style>{baseCss}{CSS}</style>
      <div className="atb">
        <div className="a-logo"><strong>ammo</strong>/<em>qbank</em></div>
        <div style={{marginLeft:"auto",display:"flex",gap:8}}>
          {block&&<button className="btn bg sm" onClick={()=>{ if(review||window.confirm("Leave this block? Unsubmitted answers are lost.")) setBlock(null); }}>End block</button>}
          {!block&&<button className="btn bg sm" onClick={onExit}>Back</button>}
        </div>
      </div>
      <div className="qb">
        {error&&<div className="card qb-pad" style={{color:"var(--wrong)"}}>{error}{!index&&<button className="btn bw" onClick={load}>Try again</button>}</div>}
        {body}
      </div>
    </div>
  );

  if(!index) return shell(!error&&<div className="em">Loading…</div>);

  if(block) {
    const q=block.questions[pos];
    const revealed=review||(block.mode==="tutor"&&!!done[q.id]);
    const correctCount=block.questions.filter(x=>picked[x.id]===x.answer).length;
    const last=pos===block.questions.length-1;
    return shell(<>
      <div className="qb-row">
        <b>Question {pos+1} of {block.questions.length}</b>
        {timing&&<span>{Math.floor(timeLeft/60)}:{String(timeLeft%60).padStart(2,"0")} left</span>}
        {review&&<span>Score {correctCount}/{block.questions.length}</span>}
      </div>
      <div className="card qb-pad">
        {q.extra&&<div><span className="qb-tag">{q.extra}</span></div>}
        <Stem text={q.stem}/>
        {LETTERS.filter(l=>q.options[l]).map(l=>{
          const cls=revealed?(l===q.answer?" right":picked[q.id]===l?" bad":""):picked[q.id]===l?" sel":"";
          return <button key={l} className={"qb-opt"+cls} disabled={revealed} onClick={()=>setPicked(p=>({...p,[q.id]:l}))}>
            <b>{l}</b><span>{q.options[l]}</span></button>;
        })}
        {revealed&&<>
          <b>{!picked[q.id]?"Not answered":picked[q.id]===q.answer?"Correct":"Incorrect"}. Answer: {q.answer}</b>
          <div className="qb-exp">{q.explanation}</div>
          {(q.sources||[]).map((s,i)=><div key={i} className="qb-src">Source: {safeUrl(s.url)?<a href={s.url} target="_blank" rel="noreferrer">{s.title||s.url}</a>:s.title}</div>)}
          <div className="qb-src">Generated {q.generatedOn}</div>
        </>}
      </div>
      <div className="qb-row">
        <button className="btn bw" disabled={pos===0} onClick={()=>setPos(pos-1)}>Previous</button>
        <button className="btn bw" disabled={last} onClick={()=>setPos(pos+1)}>Next</button>
        {block.mode==="tutor"&&!done[q.id]&&<button className="btn ba" disabled={!picked[q.id]} onClick={()=>record([q])}>Submit answer</button>}
        {timing&&<button className="btn ba" onClick={()=>{ if(window.confirm("Submit the block?")) finishTimed(); }}>Submit block</button>}
        {revealed&&history[q.id]&&<button className="btn bw" onClick={()=>toggleFlag(q)}>{history[q.id].flagged?"Unflag":"Flag"}</button>}
        {revealed&&<button className="btn bw" onClick={()=>report(q)}>Report question</button>}
        {revealed&&last&&<button className="btn bt" onClick={()=>setBlock(null)}>Finish</button>}
      </div>
    </>);
  }

  const answered=index.filter(q=>history[q.id]);
  const right=answered.filter(q=>history[q.id].correct).length;
  const names=[...new Set(index.map(q=>q.system))].sort();
  const toggle=s=>setSystems(list=>list.includes(s)?list.filter(x=>x!==s):[...list,s]);

  return shell(<>
    <div className="qb-stats">
      <div className="card qb-stat"><b>{answered.length} / {index.length}</b><span>questions done</span></div>
      <div className="card qb-stat"><b>{index.length-answered.length}</b><span>remaining</span></div>
      <div className="card qb-stat"><b>{answered.length?Math.round(right/answered.length*100)+"%":"–"}</b><span>correct on latest attempt</span></div>
    </div>
    {!index.length
      ? <div className="card em"><div className="t">No questions yet</div><p>Generated questions will appear here.</p></div>
      : <>
        <div className="card">
          <div className="ch">New block</div>
          <div className="qb-pad">
            <div className="qb-row">
              <div className="fi"><label>Questions from</label>
                <select value={status} onChange={e=>setStatus(e.target.value)}>
                  <option value="unused">Unused</option><option value="incorrect">Incorrect</option>
                  <option value="flagged">Flagged</option><option value="all">All</option>
                </select></div>
              <div className="fi"><label>Objectives</label>
                <select value={scope} onChange={e=>setScope(e.target.value)}>
                  <option value="all">All</option><option value="core">Year 4 knowledge</option>
                  <option value="extra">Year 5, skills and behaviours</option>
                </select></div>
              <div className="fi"><label>How many (max {BLOCK_MAX})</label>
                <input type="number" min="1" max={BLOCK_MAX} value={count} onChange={e=>setCount(e.target.value)}/></div>
              <div className="fi"><label>Mode</label>
                <select value={mode} onChange={e=>setMode(e.target.value)}>
                  <option value="tutor">Tutor</option><option value="timed">Timed</option>
                </select></div>
            </div>
            <div className="qb-row">
              <button className="btn ba" disabled={!size||busy} onClick={start}>{busy?"Loading…":`Start ${size} question${size===1?"":"s"}`}</button>
              <span className="qb-src">{pool.length} match</span>
            </div>
          </div>
        </div>
        <div className="card">
          <div className="ch">Topics (tick to limit a block)</div>
          <div className="qb-pad">
            {names.map(s=>{
              const all=index.filter(q=>q.system===s);
              const tried=all.filter(q=>history[q.id]);
              const ok=tried.filter(q=>history[q.id].correct).length;
              return <label key={s} className="qb-sys">
                <input type="checkbox" checked={systems.includes(s)} onChange={()=>toggle(s)}/>
                <span>{s}</span><span>{tried.length}/{all.length} done</span>
                <span>{tried.length?Math.round(ok/tried.length*100)+"%":"–"}</span>
              </label>;
            })}
          </div>
        </div>
      </>}
  </>);
}
