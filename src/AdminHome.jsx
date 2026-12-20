import { useState, useEffect } from "react";

// Same pieces as the rest of the app: navy top bar, white cards with teal headers,
// and the login photo (blurred) behind them.
const CSS = `
.ah{min-height:100vh;position:relative;background:#001c2f;display:flex;flex-direction:column}
.ah-bg{position:fixed;inset:-24px;background:url('/bg.jpg') center/cover;filter:blur(9px) saturate(1.1)}
.ah-shade{position:fixed;inset:0;background:rgba(0,28,47,.45)}
.ah .atb,.ah-wrap{position:relative}
.ah-wrap{max-width:1060px;width:100%;margin:0 auto;padding:22px;display:flex;flex-direction:column;gap:14px}
.ah .card{background:rgba(255,255,255,.95)}
.ah-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}
.ah-cards .card{display:flex;flex-direction:column}
.ah-body{padding:16px;display:flex;flex-direction:column;gap:14px;flex:1}
.ah-body .lp-btn{margin-top:auto;align-self:flex-start}
.ah-figs{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.ah-fig b{display:block;font-size:24px;font-weight:700;color:var(--text)}
.ah-fig small{font-size:11px;color:var(--muted)}
.ah-bar{height:7px;border-radius:4px;background:var(--border);overflow:hidden}
.ah-bar i{display:block;height:100%;background:var(--teal)}
.ah-line{display:grid;grid-template-columns:minmax(90px,200px) 1fr auto;gap:12px;align-items:center;font-size:13px}
.ah-note{font-size:12.5px;color:var(--muted)}
`;

const pct = (a,b) => b ? Math.round(a/b*100) : 0;
const one = (a,b) => b ? (a/b).toFixed(1) : "–";

function Fig({ value, label }) {
  return <div className="ah-fig"><b>{value ?? "–"}</b><small>{label}</small></div>;
}
function Line({ name, value, text }) {
  return <div className="ah-line"><span>{name}</span><div className="ah-bar"><i style={{width:value+"%"}}/></div><span>{text}</span></div>;
}

function Section({ title, action, onClick, children }) {
  return (
    <div className="card">
      <div className="ch">{title}</div>
      <div className="ah-body">
        <div className="ah-figs">{children}</div>
        <button className="lp-btn" onClick={onClick}>{action}</button>
      </div>
    </div>
  );
}

export default function AdminHome({ user, sbFetch, baseCss, onPick, onLogout }) {
  const [s,setS]=useState(null);
  const [error,setError]=useState("");

  useEffect(()=>{
    sbFetch("rpc/admin_dashboard",{ method:"POST", body:"{}" })
      .then(setS)
      .catch(e=>setError(e.message));
  },[sbFetch]);

  const me=s?.people.find(p=>p.username===user.uid);
  const students=s?.people.filter(p=>p.role==="student")||[];
  const cohort=students.length&&s.questions
    ? Math.round(students.reduce((t,p)=>t+pct(p.done,s.questions),0)/students.length) : 0;

  return (
    <div className="ah">
      <style>{baseCss}{CSS}</style>
      <div className="ah-bg"/>
      <div className="ah-shade"/>
      <div className="atb">
        <div className="a-logo"><strong>ammo</strong>/<em>assess</em></div>
        <div className="a-ui" style={{marginLeft:"auto"}}><strong>{user.uid}</strong>
          <button className="btn bg sm" style={{marginLeft:4}} onClick={onLogout}>Logout</button>
        </div>
      </div>
      <div className="ah-wrap">
        {error&&<div className="card ah-body">Stats unavailable: {error}</div>}

        <div className="ah-cards">
          <Section title="Admin" action="Open admin" onClick={()=>onPick("admin")}>
            <Fig value={s?.exams} label="exams"/>
            <Fig value={s?.exam_questions} label="exam questions"/>
            <Fig value={s?.sittings} label="exam sittings"/>
            <Fig value={s?.avg_score!=null?s.avg_score+"%":null} label="average score"/>
          </Section>
          <Section title="Student: exams" action="Sit an exam" onClick={()=>onPick("student")}>
            <Fig value={s?.exams} label="available to sit"/>
            <Fig value={s?.my_sittings} label="your sittings"/>
            <Fig value={s?.my_avg!=null?s.my_avg+"%":null} label="your average"/>
          </Section>
          <Section title="Student: qbank" action="Open qbank" onClick={()=>onPick("qbank")}>
            <Fig value={s&&pct(me?.done||0,s.questions)+"%"} label="you have completed"/>
            <Fig value={s&&s.questions-(me?.done||0)} label="left to do"/>
            <Fig value={me?.done?pct(me.correct,me.done)+"%":null} label="your correct rate"/>
          </Section>
        </div>

        {s&&<>
          <div className="card">
            <div className="ch">Qbank coverage</div>
            <div className="ah-body">
            <div className="ah-figs" style={{gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))"}}>
              <Fig value={s.questions} label="qbank questions"/>
              <Fig value={s.added_week} label="added in the last 7 days"/>
              <Fig value={s.los?`${s.los_covered} / ${s.los}`:null} label="LOs with questions"/>
              <Fig value={one(s.lo_questions,s.los)} label="average questions per LO"/>
              <Fig value={one(s.lo_questions,s.los_covered)} label="average per covered LO"/>
              <Fig value={s.retired} label="reported, awaiting review"/>
            </div>
            {s.los
              ? <>
                  <Line name="All LOs" value={pct(s.los_covered,s.los)} text={pct(s.los_covered,s.los)+"% covered"}/>
                  {s.units.map(u=><Line key={u.unit} name={u.unit} value={pct(u.covered,u.los)} text={`${u.covered}/${u.los} LOs · ${u.questions} Q`}/>)}
                </>
              : <div className="ah-note">No learning objectives loaded yet, so coverage cannot be shown.</div>}
            </div>
          </div>
          <div className="card">
            <div className="ch">Qbank completion</div>
            <div className="ah-body">
            {students.length>0&&<Line name="Student average" value={cohort} text={cohort+"%"}/>}
            {s.people.map(p=><Line key={p.username} name={p.username===user.uid?p.username+" (you)":p.username}
              value={pct(p.done,s.questions)} text={`${pct(p.done,s.questions)}% · ${p.done}/${s.questions}`}/>)}
            </div>
          </div>
        </>}
      </div>
    </div>
  );
}
