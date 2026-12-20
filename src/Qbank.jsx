import { useState, useEffect, useRef } from "react";

const BLOCK_MAX = 40;
const SECONDS_PER_QUESTION = 90;

const CSS = `
.qb{max-width:980px;width:100%;margin:0 auto;padding:22px;display:flex;flex-direction:column;gap:14px}
.qb-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.qb-stat{padding:14px 16px}.qb-stat b{display:block;font-size:24px}.qb-stat span{font-size:11px;color:var(--muted)}
.qb-pad{padding:16px;display:flex;flex-direction:column;gap:12px}
.qb-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.qb-sys{display:grid;grid-template-columns:auto 1fr auto auto;gap:10px;align-items:center;font-size:13px}
.qb-src{font-size:12px;color:var(--muted)}
.qb-tag{font-size:11px;font-weight:700;background:var(--al);color:#1a1200;border-radius:3px;padding:2px 8px}
`;

const safeUrl = u => /^https?:\/\//i.test(u||"");

export default function Qbank({ api, shuffle, baseCss, ExamScreen, username, onExit }) {
  const { sbFetch, sbFetchAll } = api;
  const [index,setIndex]=useState(null);      // [{id, system, extra}]
  const [history,setHistory]=useState({});    // question id -> latest attempt
  const [error,setError]=useState("");
  const [status,setStatus]=useState("unused");
  const [systems,setSystems]=useState([]);    // empty = all
  const [count,setCount]=useState("20");
  const [mode,setMode]=useState("tutor");
  const [scope,setScope]=useState("all");      // all | core | extra
  const [block,setBlock]=useState(null);      // {questions, mode, review, key, initial...}
  const [busy,setBusy]=useState(false);
  const attempts=useRef({});                  // question id -> attempt saved in this block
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
      attempts.current={};
      setBlock({ questions, mode, review:false, key:Date.now(),
        initialFlags:Object.fromEntries(questions.map(q=>[q.id,!!history[q.id]?.flagged])) });
      setError("");
    } catch(e) { setError("Could not start the block: "+e.message); }
    finally { setBusy(false); }
  }

  // Save answers that have not been saved yet. Each id is claimed first so it is sent once.
  async function record(questions, answers, flags) {
    const fresh=questions.filter(q=>answers[q.id]&&!attempts.current[q.id]);
    if(!fresh.length) return true;
    fresh.forEach(q=>{ attempts.current[q.id]={}; });
    const rows=fresh.map(q=>({ question_id:q.id, chosen:answers[q.id], correct:answers[q.id]===q.answer, flagged:!!flags[q.id] }));
    try {
      const saved=await sbFetch("qbank_attempts",{ method:"POST", body:JSON.stringify(rows) });
      const byId=Object.fromEntries(saved.map(a=>[a.question_id,a]));
      Object.assign(attempts.current,byId); setHistory(h=>({...h,...byId}));
      return true;
    } catch(e) {
      fresh.forEach(q=>{ delete attempts.current[q.id]; });
      window.alert("Answer not saved: "+e.message);
      return false;
    }
  }

  async function syncFlags(flags) {
    for (const [id,a] of Object.entries(attempts.current)) {
      if(!a.id||a.flagged===!!flags[id]) continue;
      a.flagged=!!flags[id];
      try {
        await sbFetch(`qbank_attempts?id=eq.${a.id}`,{ method:"PATCH", body:JSON.stringify({ flagged:a.flagged }) });
        setHistory(h=>({...h,[id]:{...a}}));
      } catch(e) { window.alert("Flag not saved: "+e.message); }
    }
  }

  // Tutor mode saves as each answer is submitted; flags follow any saved answer.
  async function onChange(answers, flags, submitted) {
    if(block.mode==="tutor"&&!block.review)
      await record(block.questions.filter(q=>submitted[q.id]), answers, flags);
    await syncFlags(flags);
  }

  // Timed blocks are saved on submit, then reopened for review.
  async function finish(answers, flags) {
    if(block.mode!=="timed"||block.review) return setBlock(null);
    while(!(await record(block.questions, answers, flags))) {
      if(!window.confirm("Try saving again?")) break;
    }
    setBlock({ ...block, review:true, key:block.key+1, initialAnswers:answers, initialFlags:flags,
      initialSubmitted:Object.fromEntries(block.questions.map(q=>[q.id,true])) });
  }

  async function report(q) {
    const reason=window.prompt("What is wrong with this question? It will be removed until reviewed.");
    if(reason===null) return;
    try {
      // return=minimal: the report retires the question, so nothing is read back.
      await sbFetch("qbank_reports",{ method:"POST", headers:{ Prefer:"return=minimal" }, body:JSON.stringify({ question_id:q.id, reason }) });
      setIndex(list=>list.filter(x=>x.id!==q.id));
      const rest=block.questions.filter(x=>x.id!==q.id);
      setBlock(rest.length?{...block,questions:rest}:null);
    } catch(e) { window.alert("Report not sent: "+e.message); }
  }

  const panel = q => (
    <div style={{display:"flex",flexDirection:"column",gap:6,alignItems:"flex-start",marginTop:6}}>
      {q.extra&&<span className="qb-tag">{q.extra}</span>}
      {(q.sources||[]).map((s,i)=><div key={i} className="qb-src">Source: {safeUrl(s.url)?<a href={s.url} target="_blank" rel="noreferrer">{s.title||s.url}</a>:s.title}</div>)}
      <div className="qb-src">Generated {q.generatedOn}</div>
      <button className="btn bw" onClick={()=>report(q)}>Report question</button>
    </div>
  );

  if(block) return (
    <>
      <style>{CSS}</style>
      <ExamScreen key={block.key} questions={block.questions} username={username}
        totalTime={block.questions.length*SECONDS_PER_QUESTION}
        practiceMode={block.mode==="tutor"||block.review}
        onFinish={finish} onExit={()=>setBlock(null)}
        bank={{ untimed:block.mode==="tutor"||block.review, label:block.review?"REVIEW":block.mode==="tutor"?"TUTOR":"TIMED",
          initialAnswers:block.initialAnswers, initialFlags:block.initialFlags, initialSubmitted:block.initialSubmitted,
          onChange, panel }}/>
    </>
  );

  const shell = body => (
    <div className="ash">
      <style>{baseCss}{CSS}</style>
      <div className="atb">
        <div className="a-logo"><strong>ammo</strong>/<em>qbank</em></div>
        <div style={{marginLeft:"auto",display:"flex",gap:8}}>
          <button className="btn bg sm" onClick={onExit}>Back</button>
        </div>
      </div>
      <div className="qb">
        {error&&<div className="card qb-pad" style={{color:"var(--wrong)"}}>{error}{!index&&<button className="btn bw" onClick={load}>Try again</button>}</div>}
        {body}
      </div>
    </div>
  );

  if(!index) return shell(!error&&<div className="em">Loading…</div>);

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
