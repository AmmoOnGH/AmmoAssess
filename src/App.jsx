import { useState, useEffect, useRef } from "react";
import Qbank from "./Qbank.jsx";
import AdminHome from "./AdminHome.jsx";

// ─────────────────────────────────────────────────────────────────────────────
// STORAGE HELPERS
// ─────────────────────────────────────────────────────────────────────────────
// Supabase Auth session. Tokens live for this browser tab only.
const AUTH_KEY = "_ac_auth";
function getAuth() { try { return JSON.parse(sessionStorage.getItem(AUTH_KEY)||"null"); } catch { return null; } }
function setAuth(a) { sessionStorage.setItem(AUTH_KEY, JSON.stringify(a)); }
function getSession() { return getAuth()?.user || null; }
function clearSession() { sessionStorage.removeItem(AUTH_KEY); }

function shuffle(arr) {
  const a=[...arr];
  for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
  return a;
}

const RATE_WINDOW=60000; const MAX_ATTEMPTS=5;
function checkRate(uid) {
  try {
    const key=`_ac_rl_${uid.trim().toLowerCase()}`;
    const raw=sessionStorage.getItem(key);
    const now=Date.now();
    const attempts=raw?JSON.parse(raw).filter(t=>now-t<RATE_WINDOW):[];
    if(attempts.length>=MAX_ATTEMPTS){
      const wait=Math.ceil((RATE_WINDOW-(now-attempts[0]))/1000);
      return {blocked:true,wait};
    }
    attempts.push(now);
    sessionStorage.setItem(key,JSON.stringify(attempts));
    return {blocked:false};
  } catch { return {blocked:false}; }
}

const DEMO_QUESTIONS = [
  { id:"dq1", stem:"A 58-year-old man presents with 3 months of progressive dysphagia (solids then liquids) and 8 kg weight loss. He has a 30 pack-year smoking history and drinks 30 standard drinks/week. He appears cachectic. What is the MOST likely diagnosis?", options:{A:"Achalasia",B:"Oesophageal adenocarcinoma",C:"Oesophageal squamous cell carcinoma",D:"Diffuse oesophageal spasm",E:"Plummer-Vinson syndrome"}, answer:"C", explanation:"Progressive dysphagia (solids → liquids), significant weight loss, heavy smoking and high alcohol intake in an older male strongly favours oesophageal SCC. SCC is classically associated with smoking and alcohol; adenocarcinoma is more associated with GORD/Barrett's.", tags:["upper GI","oncology","difficulty-3"], dateAdded:"2026-03-20" },
  { id:"dq2", stem:"A 34-year-old woman has intermittent dysphagia to both solids and liquids for 2 years, with regurgitation of undigested food and nocturnal cough. A barium swallow shows a 'bird-beak' appearance at the GOJ. What is the PRIMARY pathophysiological mechanism?", options:{A:"Hypertrophy of the circular muscle increasing LOS pressure",B:"Loss of inhibitory myenteric neurons causing failure of LOS relaxation",C:"Metaplastic replacement of squamous by columnar epithelium",D:"Oesophageal wall fibrosis from chronic acid reflux",E:"Upper oesophageal sphincter dysfunction from CN X palsy"}, answer:"B", explanation:"This is achalasia. Loss of inhibitory (nitrergic) neurons in the myenteric plexus causes failure of LOS relaxation and absent peristalsis. The 'bird-beak' is pathognomonic.", tags:["upper GI","physiology","difficulty-3"], dateAdded:"2026-03-20" },
  { id:"dq3", stem:"A 45-year-old obese woman with a 5-year history of heartburn/regurgitation is on omeprazole 20 mg daily with partial relief. Endoscopy reveals salmon-coloured mucosa 3 cm above the GOJ; biopsy confirms intestinal metaplasia. What is the MOST appropriate next step?", options:{A:"Increase omeprazole to 40 mg BD and repeat endoscopy in 5 years",B:"Urgent surgical referral for oesophagectomy",C:"Endoscopic surveillance with biopsies every 2–3 years",D:"Immediate referral for endoscopic mucosal resection",E:"Cease omeprazole and trial H2 receptor antagonist"}, answer:"C", explanation:"Non-dysplastic Barrett's oesophagus is managed with high-dose PPI and endoscopic surveillance every 2–3 years per current guidelines.", tags:["upper GI","gastroenterology","difficulty-2"], dateAdded:"2026-03-21" },
];

function genId() { return Date.now().toString(36)+Math.random().toString(36).slice(2); }
function fmt(s) {
  return `${String(Math.floor(s/3600)).padStart(2,"0")}:${String(Math.floor((s%3600)/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SUPABASE CLIENT
// ─────────────────────────────────────────────────────────────────────────────
const SB_URL = "https://cxvoqonhsfqemgzikwbr.supabase.co";
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN4dm9xb25oc2ZxZW1nemlrd2JyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQxNzgxMDgsImV4cCI6MjA4OTc1NDEwOH0.59JLv6iWRSh95TNDHfNemoO5Ou4odsUm84JASMH6-mc";

// Logins are usernames; Supabase Auth needs an email, so one is derived.
const EMAIL_DOMAIN = "ammo-assess.local";
const toEmail = username => `${username.trim().toLowerCase()}@${EMAIL_DOMAIN}`;

async function authFetch(path, body, token) {
  const res = await fetch(`${SB_URL}/auth/v1/${path}`, {
    method: "POST",
    headers: { "apikey": SB_KEY, "Content-Type": "application/json", ...(token?{Authorization:`Bearer ${token}`}:{}) },
    body: JSON.stringify(body||{}),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) { const e=new Error(json.msg||json.error_description||json.message||"Request failed"); e.status=res.status; throw e; }
  return json;
}

const toTokens = t => ({ access:t.access_token, refresh:t.refresh_token, expires:Date.now()+t.expires_in*1000 });

// Access tokens last about an hour, shorter than a long exam, so renew them.
// One shared promise: refresh tokens rotate and must not be used twice.
let refreshing = null;
async function accessToken() {
  const a = getAuth();
  if (!a) throw new Error("Please log in again.");
  if (a.expires - Date.now() > 60000) return a.access;
  refreshing = refreshing || authFetch("token?grant_type=refresh_token", { refresh_token:a.refresh })
    .then(t => { const next={...a, ...toTokens(t)}; setAuth(next); return next.access; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function sbFetch(path, opts={}) {
  const token = await accessToken();
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...opts,
    headers: {
      "apikey": SB_KEY,
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "Prefer": "return=representation",
      ...(opts.headers||{}),
    },
  });
  if (!res.ok) { const e=await res.text(); throw new Error(e); }
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

// Supabase returns at most 1000 rows per request, so read in pages.
async function sbFetchAll(path) {
  const all = [];
  for (;;) {
    const rows = await sbFetch(`${path}&limit=1000&offset=${all.length}`);
    all.push(...rows);
    if (rows.length < 1000) return all;
  }
}

// Load all questions from Supabase — each row has {id, data}
async function dbLoadQuestions() {
  const rows = await sbFetchAll("questions?select=id,data&order=created_at.asc,id.asc");
  return rows.map(r => ({ ...r.data, _dbId: r.id }));
}

// Load all exams from Supabase
async function dbLoadExams() {
  const rows = await sbFetch("exams?select=id,data&order=created_at.asc");
  return rows.map(r => ({ ...r.data, _dbId: r.id }));
}

// Upsert a question — insert if new, update if exists
async function dbSaveQuestion(q) {
  const { _dbId, ...data } = q;
  if (_dbId) {
    await sbFetch(`questions?id=eq.${_dbId}`, { method:"PATCH", body: JSON.stringify({ data }) });
    return { ...data, _dbId };
  } else {
    const rows = await sbFetch("questions", { method:"POST", body: JSON.stringify({ data }) });
    return { ...data, _dbId: rows[0]?.id };
  }
}

// Delete a question
async function dbDeleteQuestion(q) {
  if (q._dbId) await sbFetch(`questions?id=eq.${q._dbId}`, { method:"DELETE" });
}

// Upsert an exam
async function dbSaveExam(ex) {
  const { _dbId, ...data } = ex;
  if (_dbId) {
    await sbFetch(`exams?id=eq.${_dbId}`, { method:"PATCH", body: JSON.stringify({ data }) });
    return { ...data, _dbId };
  } else {
    const rows = await sbFetch("exams", { method:"POST", body: JSON.stringify({ data }) });
    return { ...data, _dbId: rows[0]?.id };
  }
}

// Delete an exam
async function dbDeleteExam(ex) {
  if (ex._dbId) await sbFetch(`exams?id=eq.${ex._dbId}`, { method:"DELETE" });
}

// ── User helpers ──
const toUser = p => ({ id:p.id, uid:p.username, role:p.role, assignedExam:p.assigned_exam });

async function signIn(username, password) {
  const t = await authFetch("token?grant_type=password", { email:toEmail(username), password });
  setAuth({ ...toTokens(t), user:null });
  try {
    const [p] = await sbFetch(`profiles?select=*&id=eq.${t.user.id}`);
    if (!p || (p.role!=="admin" && p.role!=="student")) throw new Error("This login has no access yet.");
    const user = toUser(p);
    setAuth({ ...getAuth(), user });
    return user;
  } catch(e) { clearSession(); throw e; }
}

function signOut() {
  const a = getAuth();
  clearSession();
  if (a) authFetch("logout?scope=local", {}, a.access).catch(()=>{});
}

async function dbLoadUsers() {
  const rows = await sbFetch("profiles?select=*&order=created_at.asc");
  return rows.map(toUser);
}

// signup does not replace the admin's own session, because tokens are only stored by signIn.
async function dbCreateUser({ uid, password, role, assignedExam }) {
  const created = await authFetch("signup", { email:toEmail(uid), password });
  const id = created.user?.id || created.id;
  const rows = await sbFetch(`profiles?id=eq.${id}`, { method:"PATCH", body: JSON.stringify({ role, assigned_exam:assignedExam||"" }) });
  if (!rows.length) throw new Error("Login created but no access was granted.");
  return toUser(rows[0]);
}

async function dbDeleteUser(u) {
  await sbFetch("rpc/admin_delete_user", { method:"POST", body: JSON.stringify({ target:u.id }) });
}

// ── Result helpers ──
async function dbSaveResult(r) {
  const rows = await sbFetch("results", { method:"POST", body: JSON.stringify({ data: r }) });
  return { ...r, _dbId: rows[0]?.id };
}

async function dbLoadResults() {
  const rows = await sbFetchAll("results?select=id,data,created_at&order=created_at.desc,id.desc");
  return rows.map(r => ({ ...r.data, _dbId: r.id, createdAt: r.created_at }));
}

// ─────────────────────────────────────────────────────────────────────────────
// ICONS
// ─────────────────────────────────────────────────────────────────────────────
const Ic = {
  menu:     <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>,
  finish:   <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="20 6 9 17 4 12"/></svg>,
  calc:     <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><circle cx="8" cy="11" r="1" fill="currentColor"/><circle cx="12" cy="11" r="1" fill="currentColor"/><circle cx="16" cy="11" r="1" fill="currentColor"/><circle cx="8" cy="15" r="1" fill="currentColor"/><circle cx="12" cy="15" r="1" fill="currentColor"/><circle cx="16" cy="15" r="1" fill="currentColor"/><circle cx="8" cy="19" r="1" fill="currentColor"/><circle cx="12" cy="19" r="1" fill="currentColor"/><circle cx="16" cy="19" r="1" fill="currentColor"/></svg>,
  colour:   <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20" fill="currentColor" opacity=".2"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>,
  lang:     <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>,
  prev:     <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15,18 9,12 15,6"/></svg>,
  next:     <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9,18 15,12 9,6"/></svg>,
  plus:     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>,
  upload:   <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>,
  download: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>,
  check:    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12"/></svg>,
  x:        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>,
  trash:    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/></svg>,
  edit:     <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>,
  eye:      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>,
  eyeOff:   <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>,
  logout:   <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>,
  user:     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>,
  exam:     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>,
  bank:     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>,
  shield:   <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
  chart:    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/><line x1="2" y1="20" x2="22" y2="20"/></svg>,
};

// ── Exam toolbar icons ──
const IC_COLOR = "rgb(212,228,255)";
const ExIc = {
  overview:   <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style={{width:"1.2em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M24 56c0-13.3 10.7-24 24-24h32c13.3 0 24 10.7 24 24v120h16c13.3 0 24 10.7 24 24s-10.7 24-24 24H40c-13.3 0-24-10.7-24-24s10.7-24 24-24h16V80h-8c-13.3 0-24-10.7-24-24m62.7 285.2c-6.5-7.4-18.3-6.9-24 1.2l-11.2 15.5c-7.7 10.8-22.7 13.3-33.5 5.6S4.7 340.8 12.4 330l11.1-15.6c23.7-33.2 72.3-35.6 99.2-4.9 21.3 24.4 20.8 60.9-1.1 84.7L86.8 432H120c13.3 0 24 10.7 24 24s-10.7 24-24 24H32c-9.5 0-18.2-5.6-22-14.4s-2.1-18.9 4.3-25.9l72-78c5.3-5.8 5.4-14.6.3-20.5zM224 64h256c17.7 0 32 14.3 32 32s-14.3 32-32 32H224c-17.7 0-32-14.3-32-32s14.3-32 32-32m0 160h256c17.7 0 32 14.3 32 32s-14.3 32-32 32H224c-17.7 0-32-14.3-32-32s14.3-32 32-32m0 160h256c17.7 0 32 14.3 32 32s-14.3 32-32 32H224c-17.7 0-32-14.3-32-32s14.3-32 32-32"/></svg>,
  finish:     <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style={{width:"1.2em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="m377.9 105.9 122.8 122.8c7.2 7.2 11.3 17.1 11.3 27.3s-4.1 20.1-11.3 27.3L377.9 406.1c-6.4 6.4-15 9.9-24 9.9-18.7 0-33.9-15.2-33.9-33.9V320H192c-17.7 0-32-14.3-32-32v-64c0-17.7 14.3-32 32-32h128v-62.1c0-18.7 15.2-33.9 33.9-33.9 9 0 17.6 3.6 24 9.9M160 96H96c-17.7 0-32 14.3-32 32v256c0 17.7 14.3 32 32 32h64c17.7 0 32 14.3 32 32s-14.3 32-32 32H96c-53 0-96-43-96-96V128c0-53 43-96 96-96h64c17.7 0 32 14.3 32 32s-14.3 32-32 32"/></svg>,
  calculator: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512" style={{width:"1em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M64 0C28.7 0 0 28.7 0 64v384c0 35.3 28.7 64 64 64h256c35.3 0 64-28.7 64-64V64c0-35.3-28.7-64-64-64zm32 64h192c17.7 0 32 14.3 32 32v32c0 17.7-14.3 32-32 32H96c-17.7 0-32-14.3-32-32V96c0-17.7 14.3-32 32-32m32 160a32 32 0 1 1-64 0 32 32 0 1 1 64 0M96 352a32 32 0 1 1 0-64 32 32 0 1 1 0 64m-32 64c0-17.7 14.3-32 32-32h96c17.7 0 32 14.3 32 32s-14.3 32-32 32H96c-17.7 0-32-14.3-32-32m128-160a32 32 0 1 1 0-64 32 32 0 1 1 0 64m32 64a32 32 0 1 1-64 0 32 32 0 1 1 64 0m64-64a32 32 0 1 1 0-64 32 32 0 1 1 0 64m32 64a32 32 0 1 1-64 0 32 32 0 1 1 64 0m-32 128a32 32 0 1 1 0-64 32 32 0 1 1 0 64"/></svg>,
  colour:     <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style={{width:"1.2em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M512 256v2.7c-.4 36.5-33.6 61.3-70.1 61.3H344c-26.5 0-48 21.5-48 48 0 3.4.4 6.7 1 9.9 2.1 10.2 6.5 20 10.8 29.9 6.1 13.8 12.1 27.5 12.1 42 0 31.8-21.6 60.7-53.4 62-3.5.1-7 .2-10.6.2C114.6 512 0 397.4 0 256S114.6 0 256 0s256 114.6 256 256m-384 32a32 32 0 1 0-64 0 32 32 0 1 0 64 0m0-96a32 32 0 1 0 0-64 32 32 0 1 0 0 64m160-96a32 32 0 1 0-64 0 32 32 0 1 0 64 0m96 96a32 32 0 1 0 0-64 32 32 0 1 0 0 64"/></svg>,
  notes:      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style={{width:"1.2em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M471.6 21.7c-21.9-21.9-57.3-21.9-79.2 0l-30.1 30 97.9 97.9 30.1-30.1c21.9-21.9 21.9-57.3 0-79.2zm-299.2 220c-6.1 6.1-10.8 13.6-13.5 21.9l-29.6 88.8c-2.9 8.6-.6 18.1 5.8 24.6s15.9 8.7 24.6 5.8l88.8-29.6c8.2-2.7 15.7-7.4 21.9-13.5l167.3-167.4-98-98zM96 64c-53 0-96 43-96 96v256c0 53 43 96 96 96h256c53 0 96-43 96-96v-96c0-17.7-14.3-32-32-32s-32 14.3-32 32v96c0 17.7-14.3 32-32 32H96c-17.7 0-32-14.3-32-32V160c0-17.7 14.3-32 32-32h96c17.7 0 32-14.3 32-32s-14.3-32-32-32z"/></svg>,
  highlight:  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512" style={{width:"1.2em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="m315 315 158.4-215-29.3-29.4L229 229zm-187 5v-71.7c0-15.3 7.2-29.6 19.5-38.6L420.6 8.4C428 2.9 437 0 446.2 0c11.4 0 22.4 4.5 30.5 12.6l54.8 54.8c8.1 8.1 12.6 19 12.6 30.5 0 9.2-2.9 18.2-8.4 25.6l-201.3 273c-9 12.3-23.4 19.5-38.6 19.5H224l-25.4 25.4c-12.5 12.5-32.8 12.5-45.3 0l-50.7-50.7c-12.5-12.5-12.5-32.8 0-45.3zM7 466.3l63-63 70.6 70.6-31 31c-4.5 4.5-10.6 7-17 7L24 512c-13.3 0-24-10.7-24-24v-4.7c0-6.4 2.5-12.5 7-17"/></svg>,
  previous:   <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" style={{width:"1.1em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M9.4 233.4c-12.5 12.5-12.5 32.8 0 45.3l160 160c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L109.2 288H416c17.7 0 32-14.3 32-32s-14.3-32-32-32H109.3l105.3-105.4c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0l-160 160z"/></svg>,
  next:       <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" style={{width:"1.1em",height:"1.2em",fill:"rgb(212,228,255)"}}><path d="M438.6 278.6c12.5-12.5 12.5-32.8 0-45.3l-160-160c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3L338.8 224H32c-17.7 0-32 14.3-32 32s14.3 32 32 32h306.7L233.4 393.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0l160-160z"/></svg>,
};
// ─────────────────────────────────────────────────────────────────────────────
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700;0,9..40,800;1,9..40,400&family=PT+Mono&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --teal:#1a3a4a;--tl:#234d62;--td:#0f2030;
  --green:#2e7d32;--gl:#4caf50;--gb:#e8f5e9;
  --amber:#e8a020;--al:#f5b942;
  --bg:#e8edf0;--panel:#fff;--border:#c8d4da;
  --text:#1a2530;--muted:#5a7080;
  --ob:#f0f4f6;--oh:#dde8ee;--os:#1a3a4a;
  --correct:#2e7d32;--cb:#e8f5e9;
  --wrong:#c62828;--wb:#ffebee;
  --sh:0 1px 3px rgba(0,0,0,.12);
}
body{font-family:'DM Sans',sans-serif;background:var(--bg);color:var(--text)}
::-webkit-scrollbar{width:5px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:#b0bec5;border-radius:3px}

/* Global dotted focus ring for all interactive elements */
*:focus{outline:none}
*:focus-visible{outline:2px dashed rgb(0,30,53);outline-offset:2px}
input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px dotted var(--teal);outline-offset:2px}

/* LOGIN */
.lp{min-height:100vh;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;padding:20px;background:#001c2f}
.lp-bg-fallback{position:absolute;inset:0;background:linear-gradient(135deg,#001c2f 0%,#002d45 40%,#001a2c 100%);z-index:0}
.lp-bg{position:absolute;inset:0;background-image:url('/bg.jpg');background-size:cover;background-position:center;opacity:.9;filter:saturate(1.1);z-index:1}
.lp-card{position:relative;z-index:2;background:rgba(255,255,255,.95);border-radius:0;width:100%;max-width:560px;box-shadow:0 8px 40px rgba(0,0,0,.45);overflow:hidden}.lp-card-hdr{background:#001c2f;padding:16px 24px}
.lp-logo{font-size:22px;font-weight:700;color:#fff;font-family:'PT Mono',monospace}
.lp-logo em{font-style:normal;color:#68e348;font-weight:400}
.lp-ver{position:fixed;top:12px;right:16px;font-size:11px;color:rgba(255,255,255,.5);font-family:'DM Sans',sans-serif;z-index:10;letter-spacing:.04em}
.lp-card-body{padding:28px 28px 20px}
.lp-card-body h2{font-size:17px;font-weight:700;color:var(--text);margin-bottom:20px}
.lp-f{display:flex;flex-direction:column;gap:4px;margin-bottom:13px}
.lp-f label{font-size:13px;font-weight:500;color:var(--text)}
.lp-f input{border:1.5px solid var(--border);border-radius:4px;padding:9px 11px;font-family:'DM Sans',sans-serif;font-size:14px;color:var(--text);transition:border-color .15s,background .15s;background:#fff}
.lp-f input:focus{outline:none;border-color:var(--teal)}
.lp-f input.has-val{background:#e5eefe;border-color:#b3c6f5}
.lp-actions{display:flex;align-items:center;gap:12px;margin-top:6px}
.lp-btn{padding:9px 24px;background:#005e7a;color:#fff;border:1px solid #000c1f;border-radius:4px;font-family:'DM Sans',sans-serif;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s;white-space:nowrap}
.lp-btn:hover{background:#006f8f}
.lp-err{color:#c62828;font-size:12px;font-weight:500;flex:1}
.lp-storage{font-size:11px;color:#8a9baa;padding:10px 28px 16px;border-top:1px solid #e8edf0;margin-top:4px}

/* STUDENT LANDING */
.sl-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;padding:20px;background:#001c2f}
.sl-card{position:relative;z-index:2;background:rgba(255,255,255,.95);border-radius:0;width:100%;max-width:560px;box-shadow:0 8px 40px rgba(0,0,0,.45);overflow:hidden}
.sl-card-hdr{background:#001c2f;padding:16px 24px;display:flex;align-items:center;justify-content:space-between}
.sl-user-banner{background:#dbe9f7;border:1px solid #b3cfe8;padding:12px 16px;margin-bottom:20px;border-radius:2px}
.sl-user-banner strong{display:block;font-size:14px;font-weight:700;color:#1a3a4a;margin-bottom:3px}
.sl-user-banner span{font-size:13px;color:#2a5070}
.sl-wait{font-size:20px;font-weight:600;color:var(--text);line-height:1.3;margin-bottom:24px}
.sl-f{display:flex;flex-direction:column;gap:5px;margin-bottom:16px}
.sl-f label{font-size:14px;font-weight:400;color:var(--text)}
.sl-f select{border:1.5px solid var(--border);border-radius:4px;padding:10px 12px;font-family:'DM Sans',sans-serif;font-size:14px;color:var(--text);background:#fff;cursor:pointer;appearance:auto}
.sl-f select:focus{outline:none;border-color:var(--teal)}
.sl-f input{border:1.5px solid var(--border);border-radius:4px;padding:10px 12px;font-family:'DM Sans',sans-serif;font-size:14px;color:var(--text);background:#fff;transition:border-color .15s}
.sl-f input:focus{outline:none;border-color:var(--teal)}
.sl-actions{display:flex;gap:10px;margin-top:8px}
.sl-body{padding:28px 28px 24px}
.sl-storage{font-size:11px;color:#8a9baa;padding:10px 28px 16px;border-top:1px solid #e8edf0}
.ash{display:flex;flex-direction:column;min-height:100vh}
.atb{background:var(--td);color:#fff;height:50px;display:flex;align-items:center;padding:0 18px;gap:12px;flex-shrink:0;border-bottom:2px solid #1a3a4a}
.a-logo{font-size:16px;font-weight:800;letter-spacing:-.3px;font-family:'DM Sans',sans-serif}
.a-logo strong{font-family:'PT Mono',monospace;font-weight:400}
.a-logo em{font-style:normal;color:#68e348;font-family:'DM Sans',sans-serif}
.a-nav{display:flex;gap:2px;flex:1;margin-left:12px}
.a-nb{display:flex;align-items:center;gap:6px;padding:6px 13px;border-radius:4px;background:none;border:none;color:rgba(255,255,255,.6);font-family:'DM Sans',sans-serif;font-size:11px;font-weight:600;cursor:pointer;text-transform:uppercase;letter-spacing:.05em;transition:all .15s}
.a-nb:hover{background:rgba(255,255,255,.1);color:#fff}
.a-nb.on{background:var(--tl);color:#fff}
.a-ui{display:flex;align-items:center;gap:8px;margin-left:auto;font-size:12px;color:rgba(255,255,255,.55)}
.a-ui strong{color:rgba(255,255,255,.9)}
.a-body{flex:1;padding:22px;display:flex;flex-direction:column;gap:14px}

/* CARDS */
.sr{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.sc{background:#fff;border-radius:6px;border:1px solid var(--border);padding:14px 18px;box-shadow:var(--sh)}
.sc .v{font-size:28px;font-weight:800;color:var(--teal);line-height:1}
.sc .l{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin-top:3px}
.card{background:#fff;border-radius:6px;border:1px solid var(--border);box-shadow:var(--sh);overflow:hidden}
.ch{background:var(--teal);color:#fff;padding:9px 14px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;display:flex;align-items:center;justify-content:space-between}

/* BUTTONS */
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:4px;border:none;font-family:'DM Sans',sans-serif;font-size:11.5px;font-weight:600;cursor:pointer;transition:all .15s;letter-spacing:.02em;white-space:nowrap}
.bt{background:var(--teal);color:#fff}.bt:hover{background:var(--tl)}
.ba{background:var(--amber);color:#1a1200}.ba:hover{background:var(--al)}
.bg{background:rgba(255,255,255,.12);color:#fff;border:1px solid rgba(255,255,255,.25)}.bg:hover{background:rgba(255,255,255,.22)}
.bw{background:#fff;color:var(--teal);border:1px solid var(--border)}.bw:hover{background:var(--ob)}
.bd{background:#ffebee;color:var(--wrong);border:1px solid #ffcdd2}.bd:hover{background:#ffcdd2}
.sm{padding:4px 9px;font-size:10.5px}
.btn:disabled{opacity:.4;cursor:not-allowed}
.ib{background:none;border:none;cursor:pointer;padding:4px;border-radius:3px;color:var(--muted);display:flex;align-items:center;transition:all .12s}
.ib:hover{background:var(--ob);color:var(--text)}
.ib.dg:hover{color:var(--wrong);background:#ffebee}

/* TABLE */
.qth{display:grid;padding:8px 13px;background:var(--teal);color:#fff;font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;gap:10px}
.qtr{display:grid;padding:10px 13px;border-bottom:1px solid var(--border);gap:10px;align-items:center;font-size:13px;cursor:pointer;transition:background .1s}
.qtr:hover{background:var(--ob)}
.qtr:last-child{border-bottom:none}
.qstem{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text)}
.qnum{font-weight:700;color:var(--teal);font-variant-numeric:tabular-nums}
.qtags{display:flex;gap:4px;flex-wrap:wrap}
.qtag{padding:2px 6px;background:var(--ob);border-radius:20px;font-size:9.5px;font-weight:600;color:var(--muted);border:1px solid var(--border)}
.qact{display:flex;gap:2px;justify-content:flex-end}
.qcc{grid-template-columns:36px 1fr 180px 72px 70px}
.ecc{grid-template-columns:36px 1fr 110px 90px 70px}

/* FILTER */
.fb{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tc{padding:3px 9px;border-radius:20px;font-size:10.5px;font-weight:600;border:1.5px solid var(--border);background:#fff;cursor:pointer;color:var(--muted);transition:all .12s;font-family:'DM Sans',sans-serif}
.tc:hover{border-color:var(--teal);color:var(--teal)}
.tc.on{background:var(--teal);color:#fff;border-color:var(--teal)}

/* MODAL */
.ov{position:fixed;inset:0;background:rgba(0,0,0,.46);display:flex;align-items:center;justify-content:center;z-index:1000;padding:20px}
.mo{background:#fff;border-radius:8px;width:100%;max-width:700px;max-height:92vh;overflow-y:auto;box-shadow:0 8px 40px rgba(0,0,0,.28)}
.mh{background:var(--teal);color:#fff;padding:12px 17px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;display:flex;align-items:center;justify-content:space-between;border-radius:8px 8px 0 0}
.mh .ib{color:rgba(255,255,255,.7)}.mh .ib:hover{color:#fff;background:rgba(255,255,255,.12)}
.mb{padding:17px;display:flex;flex-direction:column;gap:12px}
.mf{padding:13px 17px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px}
.fi{display:flex;flex-direction:column;gap:4px}
.fi label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:var(--teal)}
.fi input,.fi textarea,.fi select{border:1.5px solid var(--border);border-radius:4px;padding:7px 10px;font-family:'DM Sans',sans-serif;font-size:13px;color:var(--text);transition:border-color .12s;width:100%}
.fi input:focus,.fi textarea:focus,.fi select:focus{outline:none;border-color:var(--teal)}
.fi textarea{min-height:75px;resize:vertical;line-height:1.6}
.og{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.or{display:flex;align-items:flex-start;gap:6px}
.ol{font-weight:700;font-size:13px;padding-top:8px;color:var(--teal);min-width:14px}
.arr{display:flex;align-items:center;gap:8px;margin-top:3px}

/* BUILDER */
.bl{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
.bpool{max-height:480px;overflow-y:auto}
.bsel{max-height:480px;overflow-y:auto}
.si{display:flex;align-items:center;gap:7px;padding:8px 11px;border-bottom:1px solid var(--border);font-size:12px}
.si:last-child{border-bottom:none}
.sn{width:18px;font-weight:700;color:var(--teal);font-size:10.5px;flex-shrink:0}
.ss{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text)}

/* EXAM */
.ew{display:flex;flex-direction:column;height:100vh;overflow:hidden;background:#b0bec5}
.tb{background:rgb(0,30,53);color:rgb(212,228,255);display:flex;align-items:center;padding:0 8px;height:62px;gap:1px;flex-shrink:0}
.tb-gap{height:16px;background:#fff;flex-shrink:0}
.tbb{display:inline-flex;flex-direction:column;justify-content:space-evenly;align-items:center;border:none;border-radius:3px;padding:8px;margin:4px 1px;min-width:48px;min-height:48px;background:none;color:rgb(212,228,255);cursor:pointer;font-size:12px;font-family:'DM Sans',sans-serif;letter-spacing:.04em;text-transform:uppercase;font-weight:300;transition:background .15s;white-space:nowrap}
.tbb:hover{background:rgba(255,255,255,.12)}
.tbb:active{background:rgba(255,255,255,.25)!important}
.tbb:focus{outline:2px dashed rgba(212,228,255,0.9);outline-offset:2px}
.tbb:disabled,.tbb[aria-disabled="true"]{opacity:.66}
.tbb svg{flex-shrink:0;height:1em;width:1em}
.tt{display:inline-flex;flex-direction:column;justify-content:space-evenly;align-items:center;padding:8px;margin:4px 1px;min-width:48px;min-height:48px;font-size:12px;font-weight:300;letter-spacing:.04em;text-transform:uppercase;color:rgb(141,161,186)}
.tt .tv{font-size:16px;font-weight:300;color:rgb(212,228,255);letter-spacing:.02em;font-variant-numeric:tabular-nums;line-height:1.2}
.tt .tl{font-size:12px;font-weight:300;color:rgb(141,161,186);letter-spacing:.04em;text-transform:uppercase}
.tt.w .tv{color:var(--al)}
.ti{display:inline-flex;flex-direction:column;justify-content:space-evenly;align-items:center;padding:8px;margin:4px 1px;min-width:48px;min-height:48px;font-size:12px;font-weight:300;text-transform:uppercase;letter-spacing:.04em;color:rgb(141,161,186)}
.ti .iv{font-size:16px;font-weight:300;color:rgb(212,228,255);line-height:1.2;font-variant-numeric:tabular-nums}
.tnav{display:flex;margin-left:auto}
.tnav button{display:inline-flex;flex-direction:column;justify-content:space-evenly;align-items:center;border:none;border-radius:3px;padding:8px;margin:4px 1px;min-width:48px;min-height:48px;background:none;color:rgb(212,228,255);cursor:pointer;font-size:12px;text-transform:uppercase;font-weight:300;letter-spacing:.04em;font-family:'DM Sans',sans-serif;transition:background .15s}
.tnav button:hover{background:rgba(255,255,255,.12)}
.tnav button:active{background:rgba(255,255,255,.25)!important}
.tnav button:focus{outline:2px dashed rgba(212,228,255,0.9);outline-offset:2px}
.tnav button:disabled{opacity:.3;cursor:not-allowed}
.ab{background:var(--amber);text-align:center;font-size:12px;font-weight:700;color:#1a1200;padding:5px 0;letter-spacing:.04em;flex-shrink:0;position:relative;top:-16px;margin-bottom:-16px}
.eb{display:grid;grid-template-columns:112px 1fr 330px;flex:1;overflow:hidden;gap:0}
.eb.nav-collapsed{grid-template-columns:0 1fr 330px}

/* Nav panel */
.np{background:var(--panel);display:flex;flex-direction:column;overflow:hidden;transition:all .2s}
.nh{background:rgb(0,30,53);color:rgb(212,228,255);font-size:15px;font-weight:300;text-transform:capitalize;letter-spacing:.01em;padding:8px 11px;text-align:center;flex-shrink:0;border-right:16px solid rgb(165,165,165)}
.nl{overflow-y:scroll;-webkit-overflow-scrolling:touch;flex:1;padding:1px 0;display:flex;flex-direction:column;gap:0;margin-top:1px}
.ni{display:flex;align-items:center;justify-content:flex-start;padding:8px 8px 8px 10px;width:100%;min-height:48px;border-radius:0;cursor:pointer;font-size:13px;font-weight:600;transition:background .1s;color:var(--muted);border:none;border-bottom:1px solid #ffffff;background:#fff;position:relative;flex-shrink:0}
.ni:last-child{border-bottom:none}
.ni:hover{background:#e8f0f4}
.ni:focus{outline:2px dashed rgb(0,30,53);outline-offset:2px}
.ni.cur{background:#fff;color:var(--text);font-weight:800}
.ni.ans{background:rgb(0,109,91);color:#fff;font-weight:700}
.ni.cur.ans{background:rgb(0,109,91);color:#fff;font-weight:800;outline:2px solid rgb(0,30,53);outline-offset:-2px}
.ni.ans.wrong{background:#6D0012;color:#fff;font-weight:700}
.ni.cur.ans.wrong{background:#6D0012;color:#fff;font-weight:800;outline:2px solid rgb(0,30,53);outline-offset:-2px}
.ni-flag{position:absolute;right:7px;top:50%;transform:translateY(-50%);color:rgb(0,30,53);display:flex;align-items:center}
.ni.ans .ni-flag{color:rgba(255,255,255,.75)}
.tbb-on{background:rgba(255,255,255,.25)!important}
/* Dark mode */
.ew.dm{background:#0d1520;--bg:#0d1520;--panel:#1a2535;--border:#2a3a4a;--text:#d0dce8;--muted:#7a8fa0}
.ew.dm .tb-gap{background:#1a2535}
.ew.dm .sp,.ew.dm .ap,.ew.dm .np{background:#1a2535}
.ew.dm .ob{background:#1a2838;border-color:#2e6b5a}
.ew.dm .ob:hover:not(:disabled):not(.sel){background:rgba(0,120,100,.2)}
.ew.dm .ni{background:#1a2535;border-bottom-color:#2a3a4a}
.ew.dm .ni:hover{background:#243040}
.ew.dm .ni.cur{background:#243040}
.ew.dm .stem-table th{background:rgb(20,50,80);color:#d0dce8}
.ew.dm .stem-table td{border-color:#2a3a4a}
.ew.dm .stem-table tr:nth-child(even) td{background:#1e2a38}
.ew.dm .finish-modal{background:#1a2535;border-color:#2a4a6a}
.ew.dm .finish-modal-body{color:#d0dce8}
.ew.dm .finish-modal-ft{border-top-color:#2a3a4a}
.ew.dm .fsq{background:#1a2535;border-color:#3a5a7a;color:#d0dce8}
.ew.dm .fsq:hover{background:#243040}

/* Stem panel */
.sp{background:var(--panel);display:flex;flex-direction:column;overflow:hidden}
.shd{background:rgb(0,30,53);color:rgb(212,228,255);font-size:15px;font-weight:300;padding:8px 16px;letter-spacing:.01em;flex-shrink:0;border-right:16px solid rgb(165,165,165)}
.sbody{flex:1;overflow-y:scroll;-webkit-overflow-scrolling:touch;padding:1px 0}
.stxt{font-size:16.5px;line-height:1.5;font-weight:300;color:var(--text);margin:0 16px 16px 16px;padding-top:8px;user-select:text;-webkit-user-select:text}
.stem-table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px;line-height:1.4}
.stem-table th{background:rgb(0,30,53);color:#fff;padding:6px 10px;text-align:left;font-weight:500;font-size:13.5px}
.stem-table td{padding:6px 10px;border:1px solid #d0d0d0;vertical-align:top}
.stem-table tr:nth-child(even) td{background:#f5f5f5}
.stem-img{display:block;max-width:100%;height:auto;margin:10px 16px 4px;border:1px solid #c8d4da;border-radius:4px}
.stem-img-inline{display:block;max-width:100%;height:auto;margin:8px 0;border:1px solid #c8d4da;border-radius:4px}
.ew.dm .stem-img,.ew.dm .stem-img-inline{border-color:#2a3a4a}

/* Answer panel */
.ap{background:var(--panel);display:flex;flex-direction:column;overflow:hidden}
.ahd{background:rgb(0,30,53);color:rgb(212,228,255);font-size:15px;font-weight:300;padding:8px 13px;letter-spacing:.01em;display:flex;align-items:center;justify-content:space-between;flex-shrink:0}

/* Finish modal */
.finish-modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:600;padding:20px}
.finish-modal{background:#fff;border-radius:2px;width:100%;max-width:600px;overflow:hidden;box-shadow:5px 5px 5px rgba(0,0,0,.5);border:solid 2px rgb(0,30,53)}
.finish-modal-hdr{background:rgb(0,30,53);color:#fff;padding:14px 20px;font-size:15px;font-weight:600;font-family:'DM Sans',sans-serif;text-align:center}
.finish-modal-body{padding:1rem;font-size:13.5px;line-height:1.8;color:#2a2a2a;font-family:'DM Sans',sans-serif;text-align:center}
.finish-modal-body strong{font-weight:700;display:block;margin:8px 0 4px}
.finish-modal-ft{padding:1rem;display:flex;gap:10px;justify-content:space-between;border-top:1px solid #e0e0e0}
.finish-btn-continue{border-radius:5px;border-width:1.5px;border-style:solid;border-color:white;margin:4px 0;padding:8px 16px;background:#5e5e5e;color:#fff;font-family:'DM Sans',sans-serif;font-size:1.125rem;font-weight:400;cursor:pointer;transition:background .15s;min-width:48px;min-height:48px}
.finish-btn-continue:hover{background:#484848}
.finish-btn-continue:focus{outline:2px dashed #fff;outline-offset:2px}
.finish-btn-submit{border-radius:5px;border-width:1.5px;border-style:solid;border-color:white;margin:4px 0;padding:8px 16px;background:#b80d0d;color:#fff;font-family:'DM Sans',sans-serif;font-size:1.125rem;font-weight:400;cursor:pointer;transition:background .15s;min-width:48px;min-height:48px}
.finish-btn-submit:hover{background:#661414}
.finish-btn-submit:focus{outline:2px dashed #fff;outline-offset:2px}
.mb2{font-size:12px;font-weight:300;font-style:italic;color:#000;font-family:'DM Sans',sans-serif}
.fsq{width:55px;height:55px;background:#fff;border:1.5px solid rgb(0,30,53);border-radius:5px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:rgb(0,30,53);transition:all .15s;flex-shrink:0;min-width:48px;min-height:48px}
.fsq:hover{background:#e8f0f4}
.fsq:focus{outline:2px dashed rgb(0,30,53);outline-offset:2px}
.fsq.fl{background:rgb(0,30,53);border-color:rgb(0,30,53);color:#fff}
.flag-row{padding:8px 13px 4px;display:flex;align-items:center;justify-content:flex-end;gap:16px;flex-shrink:0}
.ab2{flex:1;overflow-y:scroll;-webkit-overflow-scrolling:touch;padding:8px 8px 100px 8px;display:flex;flex-direction:column;gap:0;margin:0}
.ob{display:flex;align-items:center;border-width:1.5px;border-style:solid;border-color:rgb(0,109,91);border-radius:5px;padding:10px 8px;margin-bottom:8px;min-width:48px;min-height:48px;height:auto;background:#fff;cursor:pointer;text-align:left;font-family:'DM Sans',sans-serif;font-size:15px;font-weight:300;line-height:1.5;color:var(--text);width:100%;flex-shrink:0;-webkit-appearance:none}
.ob:hover:not(:disabled):not(.sel){background:rgba(0,109,91,.1)}
.ob.sel{background:rgb(0,109,91);border-color:rgb(0,109,91);color:#fff}
.ob.sel:hover{background:rgb(0,109,91)}
.ob:focus{outline:2px dashed rgb(0,109,91);outline-offset:2px}
.ob:disabled{cursor:default;border-style:dashed;height:auto;min-height:48px}
.ob.cor{background:var(--cb);border-color:var(--correct);color:var(--correct)}
.ob.inc{background:var(--wb);border-color:var(--wrong);color:var(--wrong)}
.olt{font-weight:bold;min-width:16px;flex-shrink:0;margin-right:8px;padding:8px 16px}
.oic{margin-left:auto;flex-shrink:0;padding:8px}

/* Calculator overlay */
.calc-overlay{position:fixed;bottom:68px;left:50%;transform:translateX(-50%);z-index:500;background:rgb(0,30,53);border:1.5px solid rgba(255,255,255,.2);border-radius:3px;box-shadow:0 8px 16px rgba(0,0,0,.7);width:360px;font-family:'DM Sans',sans-serif;padding:0 16px 8px 16px}
.calc-display{padding:8px 0;display:flex;align-items:stretch;justify-content:flex-end;gap:8px}
.calc-expr{flex:1;padding:0 16px;border-width:1.5px;border-style:solid;border-color:rgba(255,255,255,.4);border-radius:3px;font-size:16px;color:#fff;font-family:'PT Mono',monospace;letter-spacing:.04em;min-height:48px;display:flex;align-items:center;justify-content:flex-end;word-break:break-all;background:rgba(255,255,255,.08);text-align:right}
.calc-eq{min-width:48px;min-height:48px;background:rgba(255,255,255,.15);border-width:1.5px;border-style:solid;border-color:rgba(255,255,255,.4);border-radius:3px;color:#fff;font-size:18px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s}
.calc-eq:hover{background:rgba(255,255,255,.25)}
.calc-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:0 0 4px 0}
.cb{min-height:48px;min-width:48px;border-width:1.5px;border-style:solid;border-color:rgba(255,255,255,.3);border-radius:3px;font-family:'DM Sans',sans-serif;font-size:14px;font-weight:400;cursor:pointer;transition:background .12s;display:flex;align-items:center;justify-content:center;box-shadow:none;text-shadow:none}
.cb.num{background:rgba(255,255,255,.1);color:#fff}.cb.num:hover{background:rgba(255,255,255,.2)}
.cb.op{background:rgba(255,255,255,.2);color:#fff}.cb.op:hover{background:rgba(255,255,255,.3)}
.cb.fn{background:rgba(255,255,255,.06);color:rgba(255,255,255,.8)}.cb.fn:hover{background:rgba(255,255,255,.15)}
.cb.wide{grid-column:span 2}

/* RESULTS */
.rw{min-height:100vh;background:var(--bg);display:flex;flex-direction:column}
.rb{background:var(--amber);padding:20px 36px;display:flex;align-items:center;gap:44px;flex-shrink:0}
.rs .v{font-size:32px;font-weight:800;color:var(--td);line-height:1}
.rs .l{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:rgba(0,0,0,.55);margin-top:3px}
.rl{padding:22px;display:flex;flex-direction:column;gap:16px;max-width:900px;margin:0 auto;width:100%}
.ri{background:#fff;border-radius:6px;border:1px solid var(--border);overflow:hidden;box-shadow:var(--sh)}
.rih{padding:9px 14px;display:flex;align-items:center;gap:9px;border-bottom:1px solid var(--border)}
.riqn{font-weight:700;font-size:13px;color:var(--teal)}
.rst{font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;padding:2px 7px;border-radius:20px}
.rst.correct{background:var(--cb);color:var(--correct)}
.rst.incorrect{background:var(--wb);color:var(--wrong)}
.rst.unanswered{background:#fff3e0;color:#e65100}
.ristem{padding:11px 14px;font-size:13.5px;line-height:1.72;border-bottom:1px solid var(--border)}
.riopts{padding:10px 13px;display:flex;flex-direction:column;gap:5px;border-bottom:1px solid var(--border)}
.riexp{padding:11px 14px;font-size:13px;line-height:1.65}
.riel{font-weight:700;font-size:9.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--teal);margin-bottom:5px}

/* USERS */
.ug{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px;padding:14px}
.uc{border:1px solid var(--border);border-radius:6px;padding:13px 14px;display:flex;flex-direction:column;gap:7px}
.uct{display:flex;align-items:center;gap:9px}
.uav{width:34px;height:34px;border-radius:50%;background:var(--teal);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex-shrink:0}
.uav.adm{background:var(--amber);color:#1a1200}
.unm{font-weight:700;font-size:13.5px;color:var(--text)}
.urol{font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;padding:2px 7px;border-radius:20px}
.urol.admin{background:rgba(232,160,32,.15);color:#b07800}
.urol.student{background:var(--gb);color:var(--green)}
.uex{font-size:11.5px;color:var(--muted);display:flex;align-items:center;gap:5px}

/* EMPTY */
.em{padding:44px;text-align:center;color:var(--muted);font-size:13.5px}
.em .t{font-size:17px;font-weight:700;color:var(--text);margin-bottom:7px}

/* GEN MODAL */
.gm-row{display:flex;flex-direction:column;gap:4px;margin-bottom:14px}
.gm-row label{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.gm-row input,.gm-row select,.gm-row textarea{width:100%;padding:7px 10px;border:1px solid var(--border);border-radius:5px;font-size:13.5px;font-family:'DM Sans',sans-serif;background:var(--surface);color:var(--text);box-sizing:border-box}
.gm-row textarea{resize:vertical;min-height:60px}
.gm-2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.gm-prompt{background:var(--surface);border:1px solid var(--border);border-radius:5px;padding:10px 12px;font-size:12px;font-family:'PT Mono',monospace;color:var(--text);white-space:pre-wrap;line-height:1.5;max-height:160px;overflow-y:auto;margin-bottom:14px}
.gm-copy{display:flex;align-items:center;gap:8px}
.gm-copied{font-size:12px;color:var(--teal);font-weight:600}

/* LOADING SCREEN */
.ls-wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font-family:'DM Sans',sans-serif;overflow:hidden;background-color:#001a16;background-image:url('/ls-bg.webp');background-size:cover;background-position:center;background-repeat:no-repeat}
.ls-ver{position:absolute;top:16px;right:20px;color:#fff;font-size:14px;font-weight:400;opacity:.85;z-index:1;letter-spacing:.01em}
.ls-center{position:relative;z-index:1;text-align:center;color:#fff;padding:0 60px;max-width:700px}
.ls-title{font-size:36px;font-weight:400;margin-bottom:18px;letter-spacing:-.01em;line-height:1.2}
.ls-sub{font-size:16px;font-weight:300;opacity:.82;line-height:1.6;margin-bottom:2px}
.ls-pct{font-size:72px;font-weight:300;margin-top:44px;letter-spacing:-.02em;line-height:1}

`;

// ─────────────────────────────────────────────────────────────────────────────
// LOADING SCREEN
// ─────────────────────────────────────────────────────────────────────────────
function LoadingScreen({ dataReady, onReady }) {
  const [pct,setPct]=useState(0);
  const [animDone,setAnimDone]=useState(false);
  const readyRef=useRef(false);

  useEffect(()=>{
    if(animDone&&dataReady&&!readyRef.current){readyRef.current=true;onReady();}
  },[animDone,dataReady,onReady]);

  useEffect(()=>{
    const steps=[24,51,73,91,100];
    const delays=[95,90,85,90,110];
    let i=0;
    function next(){
      if(i>=steps.length){setAnimDone(true);return;}
      setPct(steps[i]);
      const d=delays[i];i++;
      setTimeout(next,d);
    }
    next();
  },[]);

  return (
    <div className="ls-wrap">
      <style>{CSS}</style>
      <div className="ls-ver">p1b-1.14</div>
      <div className="ls-center">
        <div className="ls-title">Preparing exam, please wait…</div>
        <div className="ls-sub">Preparing can take several minutes depending on your computer specification</div>
        <div className="ls-sub">30MB storage used of 2,147MB available</div>
        <div className="ls-pct">{pct}%</div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED MODAL
// ─────────────────────────────────────────────────────────────────────────────
function Modal({ title, onClose, children, footer, wide }) {
  return (
    <div className="ov" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div className="mo" style={wide?{maxWidth:920}:{}}>
        <div className="mh">
          <span>{title}</span>
          <button className="ib" onClick={onClose}>{Ic.x}</button>
        </div>
        <div className="mb">{children}</div>
        {footer&&<div className="mf">{footer}</div>}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// LOGIN
// ─────────────────────────────────────────────────────────────────────────────
function LoginPage({ onLogin }) {
  const [un,setUn]=useState(""); const [pw,setPw]=useState("");
  const [err,setErr]=useState(""); const [locked,setLocked]=useState(false); const [wait,setWait]=useState(0);
  const [loading,setLoading]=useState(false);

  useEffect(()=>{
    if(!locked) return;
    const t=setInterval(()=>{
      setWait(w=>{if(w<=1){setLocked(false);clearInterval(t);return 0;}return w-1;});
    },1000);
    return()=>clearInterval(t);
  },[locked]);

  async function go() {
    if(locked||loading) return;
    const rate=checkRate(un);
    if(rate.blocked){setLocked(true);setWait(rate.wait);setErr(`Too many attempts. Wait ${rate.wait}s.`);return;}
    setLoading(true);
    try {
      onLogin(await signIn(un, pw));
    } catch(e) {
      setErr(e.status===400 ? "Incorrect credentials." : e.message);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="lp">
      <style>{CSS}</style>
      <div className="lp-ver">p1b-1.14</div>
      <div className="lp-bg-fallback"/>
      <div className="lp-bg"/>
      <div className="lp-card">
        <div className="lp-card-hdr">
          <div className="lp-logo">ammo/<em>assess</em></div>
        </div>
        <div className="lp-card-body">
          <h2>Enter your login credentials</h2>
          <div className="lp-f"><label>Username</label>
            <input className={un?"has-val":""} value={un} onChange={e=>{setUn(e.target.value);setErr("");}} onKeyDown={e=>e.key==="Enter"&&go()} autoFocus/>
          </div>
          <div className="lp-f"><label>Password</label>
            <input className={pw?"has-val":""} type="password" value={pw} onChange={e=>{setPw(e.target.value);setErr("");}} onKeyDown={e=>e.key==="Enter"&&go()}/>
          </div>
          <div className="lp-actions">
            <button className="lp-btn" onClick={go} disabled={locked||loading} style={(locked||loading)?{opacity:.5,cursor:"not-allowed"}:{}}>
              {locked?`Locked (${wait}s)`:loading?"Checking…":"Log in"}
            </button>
            {err&&<div className="lp-err">{err}</div>}
          </div>
        </div>
        <div className="lp-storage">30MB storage used of 296,631MB available</div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// QUESTION MODAL
// ─────────────────────────────────────────────────────────────────────────────
const BQ = { stem:"", options:{A:"",B:"",C:"",D:"",E:""}, answer:"A", explanation:"", tags:"", image:"" };
function QModal({ initial, onSave, onClose }) {
  const [f,setF]=useState(initial?{...initial,tags:initial.tags.join(", ")}:BQ);
  const [showAns,setShowAns]=useState(false);
  const sf=(k,v)=>setF(p=>({...p,[k]:v}));
  const so=(k,v)=>setF(p=>({...p,options:{...p.options,[k]:v}}));
  function save() {
    if(!f.stem.trim())return alert("Stem required.");
    if(!["A","B","C","D","E"].every(l=>f.options[l].trim()))return alert("All 5 options required.");
    onSave({...f,id:initial?.id||genId(),tags:f.tags.split(",").map(t=>t.trim()).filter(Boolean),dateAdded:initial?.dateAdded||new Date().toISOString().slice(0,10)});
  }
  return (
    <Modal title={initial?"Edit Question":"Add Question"} onClose={onClose}
      footer={<><button className="btn bw" onClick={onClose}>Cancel</button><button className="btn ba" onClick={save}>Save Question</button></>}>
      <div className="fi"><label>Stem / Clinical Vignette</label>
        <textarea rows={5} value={f.stem} onChange={e=>sf("stem",e.target.value)} placeholder="A 45-year-old patient presents with..."/>
      </div>
      <div className="fi"><label>Options</label>
        <div className="og">
          {["A","B","C","D","E"].map(l=>(
            <div key={l} className="or"><span className="ol">{l}</span>
              <input value={f.options[l]} onChange={e=>so(l,e.target.value)} placeholder={`Option ${l}`}/>
            </div>
          ))}
        </div>
      </div>
      <div className="fi"><label>Correct Answer &amp; Explanation</label>
        <div className="arr">
          <select value={f.answer} onChange={e=>sf("answer",e.target.value)} style={{width:65,flexShrink:0}}>
            {["A","B","C","D","E"].map(l=><option key={l}>{l}</option>)}
          </select>
          <button className="btn bw sm" onClick={()=>setShowAns(s=>!s)}>
            {showAns?Ic.eyeOff:Ic.eye} {showAns?"Hide explanation":"Show explanation"}
          </button>
        </div>
        {showAns&&<textarea rows={4} style={{marginTop:6}} value={f.explanation} onChange={e=>sf("explanation",e.target.value)} placeholder="Explanation..."/>}
      </div>
      <div className="fi"><label>Tags (comma separated)</label>
        <input value={f.tags} onChange={e=>sf("tags",e.target.value)} placeholder="upper GI, physiology, difficulty-3"/>
      </div>
      <div className="fi"><label>Image URL (optional)</label>
        <input value={f.image||""} onChange={e=>sf("image",e.target.value)} placeholder="https://…"/>
        {f.image&&<img src={f.image} alt="preview" style={{maxWidth:"100%",maxHeight:160,marginTop:6,borderRadius:4,border:"1px solid var(--border)"}}/>}
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// USER MODAL
// ─────────────────────────────────────────────────────────────────────────────
function UModal({ onSave, onClose, exams }) {
  const [un,setUn]=useState(""); const [pw,setPw]=useState(""); const [role,setRole]=useState("student"); const [ae,setAe]=useState("");
  function save() {
    if(!/^[A-Za-z0-9._-]+$/.test(un.trim()))return alert("ID may use letters, numbers, dot, dash and underscore.");
    if(pw.length<8)return alert("Key must be at least 8 characters.");
    onSave({uid:un.trim(),password:pw,role,assignedExam:role==="student"?ae:""});
  }
  return (
    <Modal title="Add Login" onClose={onClose}
      footer={<><button className="btn bw" onClick={onClose}>Cancel</button><button className="btn ba" onClick={save}>Create Login</button></>}>
      <div className="fi"><label>ID</label><input value={un} onChange={e=>setUn(e.target.value)} placeholder="e.g. Mock1"/></div>
      <div className="fi"><label>Key</label><input value={pw} onChange={e=>setPw(e.target.value)} type="password" placeholder="At least 8 characters"/></div>
      <div className="fi"><label>Role</label>
        <select value={role} onChange={e=>setRole(e.target.value)}>
          <option value="student">Student (exam only)</option>
          <option value="admin">Admin (full access)</option>
        </select>
      </div>
      {role==="student"&&(
        <div className="fi"><label>Assign Exam</label>
          <select value={ae} onChange={e=>setAe(e.target.value)}>
            <option value="">— No exam assigned —</option>
            {exams.map(ex=><option key={ex.id} value={ex.id}>{ex.name}</option>)}
          </select>
        </div>
      )}
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EXAM BUILDER MODAL
// ─────────────────────────────────────────────────────────────────────────────
function BuilderModal({ questions, initial, onSave, onClose }) {
  const [name,setName]=useState(initial?.name||"");
  const [dur,setDur]=useState(initial?.duration||150);
  const [practiceMode,setPracticeMode]=useState(initial?.practiceMode||false);
  const [sel,setSel]=useState(new Set(initial?.questionIds||[]));
  const [search,setSearch]=useState("");
  const [tagF,setTagF]=useState(new Set());
  const [showMoreTags,setShowMoreTags]=useState(false);

  // Drag-select state (questions)
  const dragRef=useRef({active:false,startIdx:null,mode:null,moved:false});
  const poolRef=useRef();
  // Drag-select state (tags)
  const tagDragRef=useRef({active:false});

  const allTags=[...new Set(questions.flatMap(q=>q.tags))].sort((a,b)=>{
    const rank=t=>t.match(/^SRS/i)?0:t.match(/^PBL/i)?1:2;
    const ra=rank(a),rb=rank(b);
    if(ra!==rb)return ra-rb;
    if(ra===0){const n=t=>{const m=t.match(/SRS.?([\d.]+)/i);return m?parseFloat(m[1]):999;};return n(a)-n(b);}
    if(ra===1){const bn=t=>{const m=t.match(/PBL.?(\d+)/i);return m?parseInt(m[1]):999;};const ln=t=>{const m=t.match(/LO.?(\d+)/i);return m?parseInt(m[1]):999;};const d=bn(a)-bn(b);return d!==0?d:ln(a)-ln(b);}
    return a.localeCompare(b);
  });
  const srsPblTags=allTags.filter(t=>t.match(/^SRS|^PBL/i));
  const otherTags=allTags.filter(t=>!t.match(/^SRS|^PBL/i));

  const pool=questions.filter(q=>{
    const tok=tagF.size===0||[...tagF].some(t=>q.tags.includes(t));
    const stok=!search||q.stem.toLowerCase().includes(search.toLowerCase());
    return tok&&stok;
  });

  const toggle=id=>setSel(s=>{const n=new Set(s);n.has(id)?n.delete(id):n.add(id);return n;});
  const selAll=()=>setSel(s=>{
    const allIn=pool.every(q=>s.has(q.id));
    const n=new Set(s);
    pool.forEach(q=>allIn?n.delete(q.id):n.add(q.id));
    return n;
  });

  // Tag drag handlers
  function onTagMouseDown(e,t){
    e.preventDefault();
    tagDragRef.current={active:true};
    setTagF(s=>{const n=new Set(s);n.has(t)?n.delete(t):n.add(t);return n;});
  }
  function onTagMouseEnter(t){
    if(!tagDragRef.current.active)return;
    setTagF(s=>{const n=new Set(s);n.add(t);return n;});
  }
  function onTagMouseUp(){tagDragRef.current.active=false;}

  // Mouse drag handlers — single click uses onClick; drag suppresses onClick via moved flag
  function onMouseDown(e,id,idx){
    e.preventDefault();
    const mode=sel.has(id)?"deselect":"select";
    dragRef.current={active:true,startIdx:idx,mode,moved:false};
  }
  function onMouseEnter(id,idx){
    if(!dragRef.current.active)return;
    dragRef.current.moved=true;
    const {startIdx,mode}=dragRef.current;
    const lo=Math.min(startIdx,idx); const hi=Math.max(startIdx,idx);
    setSel(s=>{
      const n=new Set(s);
      pool.forEach((q,i)=>{if(i>=lo&&i<=hi){mode==="select"?n.add(q.id):n.delete(q.id);}});
      return n;
    });
  }
  function onMouseUp(){dragRef.current.active=false;}
  function onClick(id){
    // Only fire if this was a real click (not the end of a drag)
    if(dragRef.current.moved){dragRef.current.moved=false;return;}
    toggle(id);
  }

  function save() {
    if(!name.trim())return alert("Exam name required.");
    if(sel.size===0)return alert("Select at least one question.");
    onSave({id:initial?.id||genId(),name:name.trim(),duration:dur,practiceMode,questionIds:[...sel],createdAt:initial?.createdAt||new Date().toISOString().slice(0,10)});
  }

  const allPoolSelected=pool.length>0&&pool.every(q=>sel.has(q.id));

  return (
    <div className="ov" onClick={e=>e.target===e.currentTarget&&onClose()} onMouseUp={onMouseUp}>
      <div className="mo" style={{maxWidth:920,maxHeight:"94vh"}} onMouseUp={onMouseUp}>
        <div className="mh"><span>{initial?"Edit Exam":"New Exam"}</span><button className="ib" onClick={onClose}>{Ic.x}</button></div>
        <div className="mb" style={{gap:10}}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 150px",gap:10}}>
            <div className="fi"><label>Exam Name</label><input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Mock Exam 1 – Upper GI"/></div>
            <div className="fi"><label>Duration (min)</label><input type="number" min={5} max={360} value={dur} onChange={e=>setDur(Number(e.target.value))}/></div>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:10,padding:"4px 2px"}}>
            <input type="checkbox" id="pm-toggle" checked={practiceMode} onChange={e=>setPracticeMode(e.target.checked)} style={{width:16,height:16,cursor:"pointer",flexShrink:0,accentColor:"var(--teal)"}}/>
            <label htmlFor="pm-toggle" style={{fontSize:13,cursor:"pointer",fontWeight:500,color:"var(--text)"}}>Practice mode — reveal answer &amp; explanation after each question</label>
          </div>
          <div className="bl">
            <div className="card">
              <div className="ch" style={{gap:8}}>
                <span>Question Pool ({pool.length})</span>
                <div style={{display:"flex",gap:6,marginLeft:"auto",alignItems:"center"}}>
                  <button onClick={selAll} style={{background:"rgba(255,255,255,.15)",border:"none",borderRadius:3,padding:"3px 8px",color:"#fff",fontSize:10,fontFamily:"'DM Sans',sans-serif",fontWeight:700,cursor:"pointer"}}>
                    {allPoolSelected?"Deselect all":"Select all"}
                  </button>
                  <input placeholder="Search…" value={search} onChange={e=>setSearch(e.target.value)}
                    style={{background:"rgba(255,255,255,.15)",border:"none",borderRadius:3,padding:"3px 7px",color:"#fff",fontSize:10.5,width:120,fontFamily:"'DM Sans',sans-serif"}}/>
                </div>
              </div>
              {allTags.length>0&&(
                <div style={{padding:"7px 10px",display:"flex",gap:4,flexWrap:"wrap",borderBottom:"1px solid var(--border)"}} onMouseUp={onTagMouseUp} onMouseLeave={onTagMouseUp}>
                  <button className={`tc${tagF.size===0?" on":""}`} onClick={()=>setTagF(new Set())}>All</button>
                  {srsPblTags.map(t=><button key={t} className={`tc${tagF.has(t)?" on":""}`} onMouseDown={e=>onTagMouseDown(e,t)} onMouseEnter={()=>onTagMouseEnter(t)}>{t}</button>)}
                  {otherTags.length>0&&<button className="tc" style={{borderStyle:"dashed"}} onClick={()=>setShowMoreTags(s=>!s)}>{showMoreTags?"Less ▲":"More ▼"}</button>}
                  {showMoreTags&&otherTags.map(t=><button key={t} className={`tc${tagF.has(t)?" on":""}`} onMouseDown={e=>onTagMouseDown(e,t)} onMouseEnter={()=>onTagMouseEnter(t)}>{t}</button>)}
                </div>
              )}
              <div className="bpool" ref={poolRef} style={{userSelect:"none"}} onMouseLeave={()=>{dragRef.current.active=false;}}>
                {pool.map((q,i)=>{
                  const inS=sel.has(q.id);
                  return (
                    <div key={q.id}
                      style={{display:"flex",alignItems:"center",gap:8,padding:"8px 11px",borderBottom:"1px solid var(--border)",fontSize:12,cursor:"pointer",background:inS?"var(--gb)":"#fff",transition:"background .05s"}}
                      onMouseDown={e=>onMouseDown(e,q.id,i)}
                      onMouseEnter={()=>onMouseEnter(q.id,i)}
                      onClick={()=>onClick(q.id)}>
                      <div style={{width:16,height:16,borderRadius:3,border:`1.5px solid ${inS?"var(--green)":"var(--border)"}`,background:inS?"var(--green)":"transparent",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,color:"#fff",pointerEvents:"none"}}>
                        {inS&&Ic.check}
                      </div>
                      <span style={{flex:1,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",color:inS?"var(--green)":"var(--text)",pointerEvents:"none"}}>{q.stem}</span>
                    </div>
                  );
                })}
                {pool.length===0&&<div className="em"><div className="t">No matches</div></div>}
              </div>
            </div>
            <div className="card">
              <div className="ch">Selected ({sel.size})</div>
              <div className="bsel">
                {sel.size===0?<div className="em"><div className="t" style={{fontSize:13}}>None selected</div><p>Click or drag to select questions</p></div>
                  :[...sel].map((id,i)=>{const q=questions.find(x=>x.id===id);if(!q)return null;return(
                    <div key={id} className="si">
                      <span className="sn">{i+1}</span>
                      <span className="ss">{q.stem}</span>
                      <button className="ib dg" onClick={()=>toggle(id)}>{Ic.x}</button>
                    </div>
                  );})}
              </div>
            </div>
          </div>
        </div>
        <div className="mf"><button className="btn bw" onClick={onClose}>Cancel</button><button className="btn ba" onClick={save}>Save Exam</button></div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GEN MODAL
// ─────────────────────────────────────────────────────────────────────────────
function GenModal({ onClose }) {
  const [system,setSystem]=useState("");
  const [pbl,setPbl]=useState("");
  const [loNum,setLoNum]=useState("");
  const [loDesc,setLoDesc]=useState("");
  const [count,setCount]=useState("8");
  const [diff,setDiff]=useState("spread");
  const [copied,setCopied]=useState(false);

  const diffLabel={spread:"Spread (2× difficulty-1, 4× difficulty-2, 2× difficulty-3)",easy:"Easy focus (4× difficulty-1, 3× difficulty-2, 1× difficulty-3)",hard:"Hard focus (1× difficulty-1, 3× difficulty-2, 4× difficulty-3)"}[diff]||diff;

  const prompt=`/gen-questions

System: ${system||"[system]"}
PBL Block: ${pbl||"[e.g. PBL3]"}
LO: ${loNum||"[LO#]"} — ${loDesc||"[LO description]"}
Questions: ${count||8}
Difficulty: ${diffLabel}`;

  function copyPrompt(){
    navigator.clipboard.writeText(prompt).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),2500);});
  }

  return (
    <Modal title="Generate Questions" onClose={onClose} footer={
      <div className="gm-copy">
        <button className="btn ba" onClick={copyPrompt}>{Ic.upload} Copy Prompt</button>
        {copied&&<span className="gm-copied">✓ Copied — paste into Claude Code</span>}
      </div>
    }>
      <div className="gm-2">
        <div className="gm-row"><label>System</label><input value={system} onChange={e=>setSystem(e.target.value)} placeholder="e.g. Gastrointestinal"/></div>
        <div className="gm-row"><label>PBL Block</label><input value={pbl} onChange={e=>setPbl(e.target.value)} placeholder="e.g. PBL3"/></div>
      </div>
      <div className="gm-2">
        <div className="gm-row"><label>LO Number</label><input value={loNum} onChange={e=>setLoNum(e.target.value)} placeholder="e.g. LO4"/></div>
        <div className="gm-row"><label>Questions</label><input type="number" min="1" max="30" value={count} onChange={e=>setCount(e.target.value)}/></div>
      </div>
      <div className="gm-row"><label>LO Description</label><input value={loDesc} onChange={e=>setLoDesc(e.target.value)} placeholder="e.g. Describe the management of acute pancreatitis"/></div>
      <div className="gm-row">
        <label>Difficulty Mix</label>
        <select value={diff} onChange={e=>setDiff(e.target.value)}>
          <option value="spread">Spread (30 / 40 / 30)</option>
          <option value="easy">Easy focus (50 / 37 / 13)</option>
          <option value="hard">Hard focus (13 / 37 / 50)</option>
        </select>
      </div>
      <div style={{marginBottom:6,fontSize:12,fontWeight:600,color:"var(--muted)",textTransform:"uppercase",letterSpacing:".04em"}}>Preview</div>
      <div className="gm-prompt">{prompt}</div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN — QUESTIONS TAB
// ─────────────────────────────────────────────────────────────────────────────
function AdminQ({ questions, setQuestions }) {
  const [tagF,setTagF]=useState(null);
  const [showAdd,setShowAdd]=useState(false);
  const [editing,setEditing]=useState(null);
  const [showAns,setShowAns]=useState(false);
  const [showGen,setShowGen]=useState(false);
  const fileRef=useRef();
  const allTags=[...new Set(questions.flatMap(q=>q.tags))].sort((a,b)=>{
    const rank=t=>t.match(/^SRS/i)?0:t.match(/^PBL/i)?1:2;
    const ra=rank(a),rb=rank(b);
    return ra!==rb?ra-rb:a.localeCompare(b);
  });
  const filtered=tagF?questions.filter(q=>q.tags.includes(tagF)):questions;
  function saveQ(q){
    dbSaveQuestion(q)
      .then(saved=>{
        setQuestions(prev=>{const ex=prev.find(p=>p.id===saved.id);return ex?prev.map(p=>p.id===saved.id?saved:p):[saved,...prev];});
        setShowAdd(false);setEditing(null);
      })
      .catch(e=>alert("Save failed: "+e.message));
  }
  function delQ(id){
    if(!window.confirm("Delete question?"))return;
    const q=questions.find(x=>x.id===id);
    dbDeleteQuestion(q)
      .then(()=>setQuestions(prev=>prev.filter(q=>q.id!==id)))
      .catch(e=>alert("Delete failed: "+e.message));
  }
  function expJSON(){const b=new Blob([JSON.stringify(questions.map(({_dbId,...q})=>q),null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(b);a.download=`sba-${new Date().toISOString().slice(0,10)}.json`;a.click();}
  function impJSON(e){
    const file=e.target.files[0];if(!file)return;
    const r=new FileReader();
    r.onload=async ev=>{
      try{
        const d=JSON.parse(ev.target.result);
        if(!Array.isArray(d))return alert("Expected array.");
        const existingIds=new Set(questions.map(q=>q.id));
        const newOnes=d.filter(q=>!existingIds.has(q.id));
        const saved=await Promise.all(newOnes.map(q=>dbSaveQuestion(q)));
        setQuestions(prev=>[...prev,...saved]);
        alert(`Imported ${saved.length} questions.`);
      }catch(err){alert("Import failed: "+err.message);}
    };
    r.readAsText(file);e.target.value="";
  }
  const domains=[...new Set(questions.flatMap(q=>q.tags.filter(t=>!t.startsWith("difficulty"))))].length;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:13}}>
      <div className="sr">
        <div className="sc"><div className="v">{questions.length}</div><div className="l">Total Questions</div></div>
        <div className="sc"><div className="v">{domains}</div><div className="l">Clinical Domains</div></div>
        <div className="sc"><div className="v">{allTags.length}</div><div className="l">Unique Tags</div></div>
        <div className="sc"><div className="v">{filtered.length}</div><div className="l">Showing</div></div>
      </div>
      <div style={{display:"flex",gap:7,alignItems:"center",flexWrap:"wrap"}}>
        <input ref={fileRef} type="file" accept=".json" style={{display:"none"}} onChange={impJSON}/>
        <button className="btn bw" onClick={()=>fileRef.current.click()}>{Ic.upload} Import JSON</button>
        <button className="btn bw" onClick={expJSON}>{Ic.download} Export JSON</button>
        <button className="btn bw" onClick={()=>setShowAns(s=>!s)}>{showAns?Ic.eyeOff:Ic.eye} {showAns?"Hide answers":"Show answers"}</button>
        <button className="btn bw" onClick={()=>setShowGen(true)}>{Ic.plus} Generate</button>
        <button className="btn ba" style={{marginLeft:"auto"}} onClick={()=>setShowAdd(true)}>{Ic.plus} Add Question</button>
      </div>
      {allTags.length>0&&(
        <div className="fb">
          <button className={`tc${!tagF?" on":""}`} onClick={()=>setTagF(null)}>All</button>
          {allTags.map(t=><button key={t} className={`tc${tagF===t?" on":""}`} onClick={()=>setTagF(tagF===t?null:t)}>{t}</button>)}
        </div>
      )}
      <div className="card">
        <div className="qth qcc"><span>#</span><span>Stem</span><span>Tags</span><span>Answer</span><span></span></div>
        {filtered.length===0?<div className="em"><div className="t">No questions yet</div><p>Add a question or import a JSON bank.</p></div>
          :filtered.map((q,i)=>(
            <div key={q.id} className="qtr qcc" onClick={()=>setEditing(q)}>
              <span className="qnum">{i+1}</span>
              <span className="qstem">{q.stem}</span>
              <span className="qtags">{q.tags.map(t=><span key={t} className="qtag">{t}</span>)}</span>
              <span style={{fontSize:12}}>
                {showAns?<span style={{fontWeight:700,color:"var(--teal)"}}>{q.answer}</span>
                  :<span style={{color:"var(--muted)",fontSize:10.5,display:"flex",alignItems:"center",gap:3}}>{Ic.eyeOff} hidden</span>}
              </span>
              <span className="qact" onClick={e=>e.stopPropagation()}>
                <button className="ib" onClick={()=>setEditing(q)}>{Ic.edit}</button>
                <button className="ib dg" onClick={()=>delQ(q.id)}>{Ic.trash}</button>
              </span>
            </div>
          ))}
      </div>
      {showGen&&<GenModal onClose={()=>setShowGen(false)}/>}
      {(showAdd||editing)&&<QModal initial={editing} onSave={saveQ} onClose={()=>{setShowAdd(false);setEditing(null);}}/>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN — EXAMS TAB
// ─────────────────────────────────────────────────────────────────────────────
function AdminEx({ questions, exams, setExams }) {
  const [showB,setShowB]=useState(false);
  const [editEx,setEditEx]=useState(null);
  const [genLoading,setGenLoading]=useState(false);

  function saveEx(ex){
    dbSaveExam(ex)
      .then(saved=>{
        setExams(prev=>{const e=prev.find(x=>x.id===saved.id);return e?prev.map(x=>x.id===saved.id?saved:x):[saved,...prev];});
        setShowB(false);setEditEx(null);
      })
      .catch(e=>alert("Save failed: "+e.message));
  }
  function delEx(id){
    if(!window.confirm("Delete exam?"))return;
    const ex=exams.find(x=>x.id===id);
    dbDeleteExam(ex)
      .then(()=>setExams(prev=>prev.filter(e=>e.id!==id)))
      .catch(e=>alert("Delete failed: "+e.message));
  }

  function generateFinalMock() {
    if(questions.length===0){alert("No questions in bank.");return;}
    setGenLoading(true);
    // Group questions by LO tag (tags starting with "LO-")
    const byLO={};
    questions.forEach(q=>{
      const lo=q.tags.find(t=>t.match(/^LO-/i));
      const key=lo||"untagged";
      if(!byLO[key])byLO[key]=[];
      byLO[key].push(q);
    });
    // Pick up to 2 random questions per LO, shuffle within each LO first
    const picked=[];
    Object.values(byLO).forEach(qs=>{
      const shuffled=shuffle(qs);
      picked.push(...shuffled.slice(0,2));
    });
    // Shuffle the full selection and cap at 120
    const final=shuffle(picked).slice(0,120);
    if(final.length===0){alert("Could not generate mock — check questions have LO tags.");setGenLoading(false);return;}
    const exam={
      id:genId(),
      name:`Final Mock — ${new Date().toLocaleDateString("en-AU",{day:"numeric",month:"short",year:"numeric"})}`,
      duration:150,
      questionIds:final.map(q=>q.id),
      createdAt:new Date().toISOString().slice(0,10),
    };
    dbSaveExam(exam)
      .then(saved=>{setExams(prev=>[saved,...prev]);alert(`Final Mock generated: ${final.length} questions across ${Object.keys(byLO).length} LOs.`);})
      .catch(e=>alert("Save failed: "+e.message))
      .finally(()=>setGenLoading(false));
  }
  return (
    <div style={{display:"flex",flexDirection:"column",gap:13}}>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button className="btn ba" onClick={()=>{setEditEx(null);setShowB(true);}}>{Ic.plus} New Exam</button>
        <button className="btn bt" onClick={generateFinalMock} disabled={genLoading||questions.length===0}>
          {genLoading?"Generating…":"⚡ Generate Final Mock"}
        </button>
        <span style={{fontSize:11,color:"var(--muted)",alignSelf:"center",marginLeft:4}}>
          Up to 2 questions per LO, capped at 120, shuffled
        </span>
      </div>
      <div className="card">
        <div className="ch">Saved Exams ({exams.length})</div>
        <div className="qth ecc"><span>#</span><span>Name</span><span>Questions</span><span>Duration</span><span></span></div>
        {exams.length===0?<div className="em"><div className="t">No exams yet</div><p>Create an exam by selecting questions from the bank.</p></div>
          :exams.map((ex,i)=>(
            <div key={ex.id} className="qtr ecc" onClick={()=>{setEditEx(ex);setShowB(true);}}>
              <span className="qnum">{i+1}</span>
              <span className="qstem" style={{fontWeight:600,display:"flex",alignItems:"center",gap:7}}>
                {ex.name}
                {ex.practiceMode&&<span style={{fontSize:9.5,fontWeight:700,background:"#e8f5e9",color:"var(--green)",border:"1px solid #a5d6a7",borderRadius:20,padding:"1px 7px",flexShrink:0}}>Practice</span>}
              </span>
              <span style={{fontSize:12}}>{ex.questionIds.length} Q</span>
              <span style={{fontSize:12}}>{ex.duration} min</span>
              <span className="qact" onClick={e=>e.stopPropagation()}>
                <button className="ib" onClick={()=>{setEditEx(ex);setShowB(true);}}>{Ic.edit}</button>
                <button className="ib dg" onClick={()=>delEx(ex.id)}>{Ic.trash}</button>
              </span>
            </div>
          ))}
      </div>
      {showB&&<BuilderModal questions={questions} initial={editEx} onSave={saveEx} onClose={()=>{setShowB(false);setEditEx(null);}}/>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN — USERS TAB
// ─────────────────────────────────────────────────────────────────────────────
function AdminUsers({ exams }) {
  const [users,setUsers]=useState([]);
  const [loading,setLoading]=useState(true);
  const [showAdd,setShowAdd]=useState(false);

  useEffect(()=>{
    dbLoadUsers()
      .then(u=>setUsers(u))
      .catch(e=>alert("Failed to load users: "+e.message))
      .finally(()=>setLoading(false));
  },[]);

  function addU(u){
    if(users.some(x=>x.uid.toLowerCase()===u.uid.toLowerCase())) return alert("ID already exists.");
    dbCreateUser(u)
      .then(saved=>{ setUsers(prev=>[...prev,saved]); setShowAdd(false); })
      .catch(e=>alert("Save failed: "+e.message));
  }

  function delU(u){
    if(u.id===getSession()?.id){alert("You cannot delete your own login.");return;}
    if(!window.confirm(`Delete "${u.uid}"?`))return;
    dbDeleteUser(u)
      .then(()=>setUsers(prev=>prev.filter(x=>x.uid!==u.uid)))
      .catch(e=>alert("Delete failed: "+e.message));
  }

  return (
    <div style={{display:"flex",flexDirection:"column",gap:13}}>
      <div style={{display:"flex",gap:8,alignItems:"center"}}>
        <button className="btn ba" onClick={()=>setShowAdd(true)}>{Ic.plus} Add Login</button>
        {loading&&<span style={{fontSize:12,color:"var(--muted)"}}>Loading…</span>}
      </div>
      <div className="card">
        <div className="ch">Active Logins ({users.length})</div>
        {users.length===0&&!loading
          ?<div className="em"><div className="t">No logins yet</div><p>Add your first login above.</p></div>
          :<div className="ug">
            {users.map(u=>{
              const ex=u.assignedExam?exams.find(e=>e.id===u.assignedExam):null;
              return(
                <div key={u.uid} className="uc">
                  <div className="uct">
                    <div className={`uav${u.role==="admin"?" adm":""}`}>{u.uid[0].toUpperCase()}</div>
                    <div><div className="unm">{u.uid}</div><span className={`urol ${u.role}`}>{u.role}</span></div>
                    <button className="ib dg" style={{marginLeft:"auto"}} onClick={()=>delU(u)}>{Ic.trash}</button>
                  </div>
                  {u.role==="student"&&<div className="uex">{Ic.exam}{ex?ex.name:<em style={{fontStyle:"italic"}}>No exam assigned</em>}</div>}
                </div>
              );
            })}
          </div>
        }
      </div>
      {showAdd&&<UModal exams={exams} onSave={addU} onClose={()=>setShowAdd(false)}/>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN — RESULTS TAB
// ─────────────────────────────────────────────────────────────────────────────
function AdminResults({ exams }) {
  const [results,setResults]=useState([]);
  const [loading,setLoading]=useState(true);
  const [expanded,setExpanded]=useState(null); // result _dbId
  const [examFilter,setExamFilter]=useState("all");

  useEffect(()=>{
    dbLoadResults()
      .then(r=>setResults(r))
      .catch(e=>alert("Failed to load results: "+e.message))
      .finally(()=>setLoading(false));
  },[]);

  const filtered=examFilter==="all"?results:results.filter(r=>r.examId===examFilter);

  // Cohort stats for a given exam
  function cohortStats(examId) {
    const ers=results.filter(r=>r.examId===examId);
    if(!ers.length) return null;
    const avg=Math.round(ers.reduce((s,r)=>s+r.pct,0)/ers.length);
    // Question difficulty — how many got each question wrong
    const qWrong={};
    ers.forEach(r=>{
      r.breakdown?.forEach(b=>{
        if(!b.correct){ qWrong[b.stem]=(qWrong[b.stem]||0)+1; }
      });
    });
    const hardest=Object.entries(qWrong).sort((a,b)=>b[1]-a[1]).slice(0,5);
    // PBL weakness
    const pblTotals={};
    ers.forEach(r=>{
      r.breakdown?.forEach(b=>{
        b.tags?.filter(t=>t.match(/^PBL-/i)).forEach(pbl=>{
          if(!pblTotals[pbl])pblTotals[pbl]={c:0,t:0};
          pblTotals[pbl].t++;
          if(b.correct)pblTotals[pbl].c++;
        });
      });
    });
    const weakPBL=Object.entries(pblTotals).map(([k,v])=>({k,pct:Math.round(v.c/v.t*100),c:v.c,t:v.t})).sort((a,b)=>a.pct-b.pct).slice(0,5);
    return {avg,hardest,weakPBL,n:ers.length};
  }

  function Bar({pct}){
    const c=pct>=70?"var(--green)":pct>=50?"var(--amber)":"var(--wrong)";
    return <div style={{height:7,borderRadius:4,background:"var(--border)",overflow:"hidden",flex:1,minWidth:80}}>
      <div style={{height:"100%",width:`${pct}%`,background:c,borderRadius:4}}/>
    </div>;
  }

  const uniqueExams=[...new Map(results.map(r=>[r.examId,{id:r.examId,name:r.examName}])).values()];

  return (
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      {/* Summary stats */}
      <div className="sr">
        <div className="sc"><div className="v">{results.length}</div><div className="l">Total Attempts</div></div>
        <div className="sc"><div className="v">{[...new Set(results.map(r=>r.uid))].length}</div><div className="l">Students</div></div>
        <div className="sc"><div className="v">{uniqueExams.length}</div><div className="l">Exams Sat</div></div>
        <div className="sc"><div className="v">{results.length?Math.round(results.reduce((s,r)=>s+r.pct,0)/results.length):0}%</div><div className="l">Overall Avg</div></div>
      </div>

      {/* Exam filter */}
      {uniqueExams.length>1&&(
        <div className="fb">
          <button className={`tc${examFilter==="all"?" on":""}`} onClick={()=>setExamFilter("all")}>All Exams</button>
          {uniqueExams.map(e=><button key={e.id} className={`tc${examFilter===e.id?" on":""}`} onClick={()=>setExamFilter(e.id)}>{e.name}</button>)}
        </div>
      )}

      {/* Cohort analytics per exam */}
      {examFilter!=="all"&&(()=>{
        const cs=cohortStats(examFilter);
        if(!cs)return null;
        return(
          <div className="card" style={{marginBottom:4}}>
            <div className="ch">Cohort Analytics — {filtered[0]?.examName} ({cs.n} attempt{cs.n!==1?"s":""})</div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:0}}>
              <div style={{padding:"14px 18px",borderRight:"1px solid var(--border)"}}>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em",color:"var(--muted)",marginBottom:10}}>Cohort Average</div>
                <div style={{fontSize:36,fontWeight:800,color:"var(--teal)"}}>{cs.avg}%</div>
                <div style={{fontSize:11,color:"var(--muted)",marginTop:3}}>{cs.n} submission{cs.n!==1?"s":""}</div>
              </div>
              <div style={{padding:"14px 18px"}}>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em",color:"var(--muted)",marginBottom:8}}>Weakest PBL Blocks</div>
                {cs.weakPBL.length===0?<div style={{fontSize:12,color:"var(--muted)"}}>No PBL tags found</div>
                  :cs.weakPBL.map(({k,pct,c,t})=>(
                    <div key={k} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                      <span style={{fontSize:12,minWidth:60,color:"var(--text)"}}>{k}</span>
                      <Bar pct={pct}/>
                      <span style={{fontSize:11,color:"var(--muted)",minWidth:52,textAlign:"right"}}>{c}/{t} · {pct}%</span>
                    </div>
                  ))}
              </div>
            </div>
            {cs.hardest.length>0&&(
              <div style={{padding:"12px 18px",borderTop:"1px solid var(--border)"}}>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em",color:"var(--muted)",marginBottom:8}}>Most Missed Questions</div>
                {cs.hardest.map(([stem,n],i)=>(
                  <div key={i} style={{display:"flex",alignItems:"flex-start",gap:10,marginBottom:6,fontSize:12}}>
                    <span style={{background:"var(--wrong)",color:"#fff",borderRadius:3,padding:"1px 6px",fontWeight:700,flexShrink:0}}>{n}✗</span>
                    <span style={{color:"var(--text)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{stem}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Attempts table */}
      <div className="card">
        <div className="ch">
          {examFilter==="all"?"All Attempts":filtered[0]?.examName||"Attempts"} ({filtered.length})
          {loading&&<span style={{fontWeight:300,opacity:.7,marginLeft:8}}>Loading…</span>}
        </div>
        <div className="qth" style={{gridTemplateColumns:"1fr 140px 90px 90px 100px",display:"grid",padding:"8px 14px",gap:10}}>
          <span>Student</span><span>Exam</span><span>Score</span><span>%</span><span>Date</span>
        </div>
        {filtered.length===0&&!loading
          ?<div className="em"><div className="t">No results yet</div><p>Results appear here once students complete exams.</p></div>
          :filtered.map(r=>(
            <div key={r._dbId}>
              <div style={{display:"grid",gridTemplateColumns:"1fr 140px 90px 90px 100px",padding:"11px 14px",gap:10,alignItems:"center",borderBottom:"1px solid var(--border)",cursor:"pointer",transition:"background .1s",background:expanded===r._dbId?"var(--ob)":"#fff"}}
                onClick={()=>setExpanded(expanded===r._dbId?null:r._dbId)}>
                <span style={{fontWeight:600,fontSize:13}}>{r.uid}</span>
                <span style={{fontSize:12,color:"var(--muted)",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.examName}</span>
                <span style={{fontSize:13}}>{r.score}/{r.total}</span>
                <div style={{display:"flex",alignItems:"center",gap:6}}>
                  <Bar pct={r.pct}/>
                  <span style={{fontSize:12,fontWeight:700,minWidth:32}}>{r.pct}%</span>
                </div>
                <span style={{fontSize:11,color:"var(--muted)"}}>{r.date}</span>
              </div>
              {expanded===r._dbId&&(
                <div style={{background:"#f8fafb",borderBottom:"1px solid var(--border)",padding:"14px 18px"}}>
                  <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em",color:"var(--muted)",marginBottom:10}}>
                    Question Breakdown — {r.uid} on {r.examName}
                  </div>
                  <div style={{display:"flex",flexDirection:"column",gap:5}}>
                    {r.breakdown?.map((b,i)=>(
                      <div key={i} style={{display:"flex",alignItems:"center",gap:10,fontSize:12}}>
                        <span style={{width:20,fontWeight:700,color:"var(--teal)",flexShrink:0}}>Q{i+1}</span>
                        <span style={{flex:1,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",color:"var(--text)"}}>{b.stem}</span>
                        <span style={{flexShrink:0,fontWeight:700,color:b.correct?"var(--green)":"var(--wrong)"}}>{b.correct?"✓":"✗"}</span>
                        <span style={{flexShrink:0,fontSize:11,color:"var(--muted)",minWidth:80,textAlign:"right"}}>{b.tags?.find(t=>t.match(/^LO-/i))||""}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
function AdminShell({ user, onLogout, onHome }) {
  const [tab,setTab]=useState("questions");
  const [questions,setQuestions]=useState([]);
  const [exams,setExams]=useState([]);
  const [loading,setLoading]=useState(true);
  const tabs=[{id:"questions",label:"Question Bank",ic:Ic.bank},{id:"exams",label:"Exams",ic:Ic.exam},{id:"users",label:"Users",ic:Ic.shield},{id:"results",label:"Results",ic:Ic.chart}];

  useEffect(()=>{
    Promise.all([dbLoadQuestions(), dbLoadExams()])
      .then(([qs,exs])=>{ setQuestions(qs); setExams(exs); })
      .catch(e=>alert("Failed to load from database: "+e.message))
      .finally(()=>setLoading(false));
  },[]);

  return (
    <div className="ash">
      <style>{CSS}</style>
      <div className="atb">
        <div className="a-logo"><strong>ammo</strong>/<em>assess</em></div>
        <nav className="a-nav">
          {tabs.map(t=><button key={t.id} className={`a-nb${tab===t.id?" on":""}`} onClick={()=>setTab(t.id)}>{t.ic}{t.label}</button>)}
        </nav>
        <div className="a-ui">{Ic.user}<strong>{user.uid}</strong>
          <button className="btn bg sm" style={{marginLeft:4}} onClick={onHome}>Home</button>
          <button className="btn bg sm" style={{marginLeft:4}} onClick={onLogout}>{Ic.logout} Logout</button>
        </div>
      </div>
      <div className="a-body">
        {loading
          ? <div style={{display:"flex",alignItems:"center",justifyContent:"center",flex:1,fontSize:14,color:"var(--muted)",gap:10,paddingTop:60}}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{animation:"spin 1s linear infinite"}}><path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" opacity=".25"/><path d="M21 12a9 9 0 0 1-9 9"/></svg>
              Loading from database…
              <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
            </div>
          : <>
              {tab==="questions"&&<AdminQ questions={questions} setQuestions={setQuestions}/>}
              {tab==="exams"&&<AdminEx questions={questions} exams={exams} setExams={setExams}/>}
              {tab==="users"&&<AdminUsers exams={exams}/>}
              {tab==="results"&&<AdminResults exams={exams}/>}
            </>
        }
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EXAM MODE
// ─────────────────────────────────────────────────────────────────────────────
function getAmberMsg(timeLeft, totalTime) {
  if (totalTime - timeLeft <= 3) return `Exam time: ${Math.round(totalTime/60)} minutes`;
  if (timeLeft <= 60  && timeLeft > 57)   return "1 minute remaining";
  if (timeLeft <= 600 && timeLeft > 597)  return "10 minutes remaining";
  if (timeLeft <= 3600 && timeLeft > 3597) return "1 hour remaining";
  return null;
}

// `bank` is only passed by the qbank: saved state, a change hook and an extra panel.
function ExamMode({ questions, totalTime, username, onFinish, onExit, practiceMode, bank }) {
  const [cur,setCur]=useState(0);
  const [ans,setAns]=useState(bank?.initialAnswers||{});
  const [flags,setFlags]=useState(bank?.initialFlags||{});
  const [submitted,setSubmitted]=useState(bank?.initialSubmitted||{});
  useEffect(()=>{ bank?.onChange(ans,flags,submitted); },[ans,flags,submitted]);
  const [tLeft,setTLeft]=useState(totalTime);
  const [amberMsg,setAmberMsg]=useState(bank?.untimed?null:`Exam time: ${Math.round(totalTime/60)} minutes`);
  const [showCalc,setShowCalc]=useState(false);
  const [calcExpr,setCalcExpr]=useState("");
  const [navOpen,setNavOpen]=useState(true);
  const [showFinish,setShowFinish]=useState(false);
  const [highlightOn,setHighlightOn]=useState(false);
  const [highlights,setHighlights]=useState({});
  const [darkMode,setDarkMode]=useState(()=>{try{return localStorage.getItem('exam-dm')==='1'}catch{return false}});
  const timerR=useRef(); const amberR=useRef();

  useEffect(()=>{try{localStorage.setItem('exam-dm',darkMode?'1':'0')}catch{}},[darkMode]);

  function calcPress(val) {
    if(val==="C"){ setCalcExpr(""); return; }
    if(val==="⌫"){ setCalcExpr(e=>e.slice(0,-1)); return; }
    if(val==="="||val==="Enter"){
      try {
        // Safe eval: only allow digits, operators, parens, dot, spaces
        const safe=calcExpr.replace(/[^0-9+\-*/.()% ]/g,"");
        // Replace % with /100
        const result=Function('"use strict";return('+safe.replace(/%/g,"/100")+")")();
        const rounded=parseFloat(result.toFixed(10)).toString();
        setCalcExpr(rounded);
      } catch { setCalcExpr("Error"); }
      return;
    }
    setCalcExpr(e=>(e==="Error"?"":e)+val);
  }

  // Keyboard support for calculator
  useEffect(()=>{
    if(!showCalc) return;
    function onKey(e){
      if(e.key==="Escape"){setShowCalc(false);return;}
      if(e.key==="Enter"||e.key==="="){ calcPress("="); return; }
      if(e.key==="Backspace"){ calcPress("⌫"); return; }
      if(/^[0-9+\-*/.()%]$/.test(e.key)){ calcPress(e.key); }
    }
    window.addEventListener("keydown",onKey);
    return()=>window.removeEventListener("keydown",onKey);
  },[showCalc,calcExpr]);

  // Keyboard shortcuts: arrows=navigate, 1-5=select option, f=flag, space=submit
  useEffect(()=>{
    function onKey(e){
      if(showCalc) return;
      const tag=e.target.tagName;
      if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT") return;
      const q=questions[cur];
      const isSubmittedQ=practiceMode&&submitted[q.id];
      if(e.key==="ArrowLeft"){
        e.preventDefault();
        if(cur>0) setCur(c=>c-1);
        return;
      }
      if(e.key==="ArrowRight"){
        e.preventDefault();
        if(cur<questions.length-1) setCur(c=>c+1);
        else setShowFinish(true);
        return;
      }
      if(!isSubmittedQ&&["1","2","3","4","5"].includes(e.key)){
        const letter=["A","B","C","D","E"][parseInt(e.key)-1];
        setAns(a=>({...a,[q.id]:letter}));
        return;
      }
      if(e.key==="f"||e.key==="F"){
        setFlags(f=>({...f,[q.id]:!f[q.id]}));
        return;
      }
      if(e.key===" "&&practiceMode&&!isSubmittedQ&&ans[q.id]&&tag!=="BUTTON"){
        e.preventDefault();
        setSubmitted(s=>({...s,[q.id]:true}));
        return;
      }
    }
    window.addEventListener("keydown",onKey);
    return()=>window.removeEventListener("keydown",onKey);
  },[showCalc,cur,questions,practiceMode,submitted,ans]);

  useEffect(()=>{
    if(bank?.untimed) return;
    amberR.current=setTimeout(()=>setAmberMsg(null),30000);
    timerR.current=setInterval(()=>{
      setTLeft(t=>{
        if(t<=1){clearInterval(timerR.current);return 0;}
        const n=t-1;
        const msg=getAmberMsg(n,totalTime);
        if(msg){setAmberMsg(msg);clearTimeout(amberR.current);amberR.current=setTimeout(()=>setAmberMsg(null),30000);}
        return n;
      });
    },1000);
    return()=>{clearInterval(timerR.current);clearTimeout(amberR.current);};
  },[]);

  useEffect(()=>{if(tLeft===0)onFinish(ans,flags);},[tLeft]);

  const q=questions[Math.min(cur,questions.length-1)];
  const warn=!bank?.untimed&&tLeft<300;

  function handleStemMouseUp(){
    if(!highlightOn) return;
    const sel=window.getSelection();
    if(!sel||sel.rangeCount===0||sel.isCollapsed) return;
    const selectedText=sel.toString();
    if(!selectedText.trim()) return;
    const qId=questions[cur].id;
    setHighlights(h=>{
      const existing=h[qId]||[];
      if(existing.includes(selectedText)){
        return {...h,[qId]:existing.filter(t=>t!==selectedText)};
      }
      return {...h,[qId]:[...existing,selectedText]};
    });
    sel.removeAllRanges();
  }

  function renderStemWithHighlights(text,qId){
    const hl=highlights[qId];
    if(!hl||hl.length===0) return text;
    const sorted=[...hl].sort((a,b)=>b.length-a.length);
    const escaped=sorted.map(h=>h.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
    const regex=new RegExp(`(${escaped.join("|")})`,`g`);
    const parts=text.split(regex);
    return parts.map((part,i)=>{
      if(hl.includes(part)){
        return(
          <mark key={i}
            style={{background:"#fff176",borderRadius:2,padding:"0 1px",cursor:"pointer"}}
            title="Click to remove highlight"
            onClick={e=>{
              e.stopPropagation();
              setHighlights(h=>({...h,[qId]:(h[qId]||[]).filter(t=>t!==part)}));
            }}>
            {part}
          </mark>
        );
      }
      return part;
    });
  }

  function renderStemWithImages(text,qId){
    // Split on ![alt](url) markdown image syntax
    const imgRe=/!\[([^\]]*)\]\(([^)]+)\)/g;
    if(!imgRe.test(text))return renderStemWithHighlights(text,qId);
    const parts=[];let last=0;let m;imgRe.lastIndex=0;
    while((m=imgRe.exec(text))!==null){
      if(m.index>last)parts.push(renderStemWithHighlights(text.slice(last,m.index),qId));
      parts.push(<img key={m.index} src={m[2]} alt={m[1]||"figure"} className="stem-img-inline"/>);
      last=m.index+m[0].length;
    }
    if(last<text.length)parts.push(renderStemWithHighlights(text.slice(last),qId));
    return parts;
  }

  function renderStem(text,qId){
    if(!text.includes('|')&&!text.includes('\n'))return renderStemWithImages(text,qId);
    function parseRow(row){
      const t=row.trim();
      const inner=t.startsWith('|')?t.slice(1):t;
      const stripped=inner.endsWith('|')?inner.slice(0,-1):inner;
      return stripped.split('|').map(c=>c.trim());
    }
    const lines=text.split('\n');
    const segments=[];
    let textLines=[];
    for(const line of lines){
      const t=line.trim();
      const isPipe=t.includes('|')&&t.split('|').filter(c=>c.trim()).length>=2;
      if(isPipe){
        if(textLines.length>0){segments.push({type:'text',content:textLines.join('\n')});textLines=[];}
        const last=segments[segments.length-1];
        if(last&&last.type==='table')last.rows.push(line);
        else segments.push({type:'table',rows:[line]});
      }else{
        textLines.push(line);
      }
    }
    if(textLines.length>0)segments.push({type:'text',content:textLines.join('\n')});
    if(segments.length===1&&segments[0].type==='text')return renderStemWithImages(text,qId);
    return segments.map((seg,si)=>{
      if(seg.type==='table'){
        const rows=seg.rows.filter(r=>!/^[\s|:-]+$/.test(r.trim()));
        if(!rows.length)return null;
        const cells=rows.map(parseRow);
        const[headers,...body]=cells;
        return(
          <table key={si} className="stem-table">
            <thead><tr>{headers.map((h,hi)=><th key={hi}>{h}</th>)}</tr></thead>
            <tbody>{body.map((row,ri)=><tr key={ri}>{row.map((c,ci)=><td key={ci}>{c}</td>)}</tr>)}</tbody>
          </table>
        );
      }
      const content=seg.content;
      if(!content.includes('\n'))return renderStemWithImages(content,qId);
      const ls=content.split('\n');
      return(
        <span key={si}>
          {ls.flatMap((l,li)=>{
            const hl=renderStemWithImages(l,qId);
            const a=Array.isArray(hl)?hl:[hl];
            return li<ls.length-1?[...a,<br key={`${si}-${li}`}/>]:a;
          })}
        </span>
      );
    });
  }

  return (
    <div className={`ew${darkMode?" dm":""}`}>
      <style>{CSS}</style>
      <div className="tb">
        <button className="tbb" onClick={()=>setNavOpen(o=>!o)}>
          {ExIc.overview}<span>Overview</span>
        </button>
        <button className="tbb" onClick={()=>setShowFinish(true)}>
          {ExIc.finish}<span>Finish</span>
        </button>
        <button className="tbb" onClick={()=>setShowCalc(s=>!s)}>{ExIc.calculator}<span>Calculator</span></button>
        <button className={`tbb${darkMode?" tbb-on":""}`} onClick={()=>setDarkMode(d=>!d)}>{ExIc.colour}<span>Colour</span></button>
        <div className={`tt${warn?" w":""}`}>
          <span className="tv">{bank?.untimed?"--:--":fmt(tLeft)}</span>
          <span className="tl">{bank?.untimed?"Untimed":"Time Remaining"}</span>
        </div>
        <button className="tbb">{ExIc.notes}<span>Notes</span></button>
        <button className={`tbb${highlightOn?" tbb-on":""}`} onClick={()=>setHighlightOn(h=>!h)}>{ExIc.highlight}<span>Highlight</span></button>
        <div className="ti"><span className="iv">{username}</span><span>User ID</span></div>
        <div className="tnav">
          <button onClick={()=>setCur(c=>c-1)} disabled={cur===0}>{ExIc.previous}<span>Previous</span></button>
          <button onClick={()=>{
            if(cur===questions.length-1) setShowFinish(true);
            else setCur(c=>c+1);
          }}>{ExIc.next}<span>Next</span></button>
        </div>
      </div>

      <div className="tb-gap"/>
      {amberMsg&&<div className="ab">{amberMsg}</div>}

      {/* Calculator overlay */}
      {showCalc&&(
        <div className="calc-overlay">
          <div className="calc-display">
            <span className="calc-expr">{calcExpr||<span style={{opacity:.35}}>0</span>}</span>
            <button className="calc-eq" onClick={()=>calcPress("=")}>=</button>
          </div>
          <div className="calc-grid">
            {[
              ["C","⌫","%","÷"],
              ["7","8","9","×"],
              ["4","5","6","−"],
              ["1","2","3","+"],
              ["0",".","(",")",],
            ].map((row,ri)=>row.map((k,ki)=>{
              const isOp=["÷","×","−","+","%"].includes(k);
              const isFn=["C","⌫","(",")"].includes(k);
              const realVal=k==="÷"?"/":k==="×"?"*":k==="−"?"-":k;
              return(
                <button key={ri+"-"+ki}
                  className={`cb ${isFn?"fn":isOp?"op":"num"}`}
                  onClick={()=>calcPress(realVal)}>
                  {k}
                </button>
              );
            }))}
          </div>
        </div>
      )}

      <div className={`eb${navOpen?"":" nav-collapsed"}`} style={{flex:1,overflow:"hidden",display:"grid"}}>
        {/* Navigator */}
        <div className="np" style={navOpen?{}:{width:0,overflow:"hidden",borderRight:"none"}}>
          <div className="nh">Overview</div>
          <div className="nl">
            {questions.map((q,i)=>{
              const isWrong=practiceMode&&submitted[q.id]&&ans[q.id]&&ans[q.id]!==q.answer;
              return(
                <div key={q.id}
                  className={`ni${i===cur?" cur":""}${ans[q.id]?" ans":""}${isWrong?" wrong":""}`}
                  onClick={()=>setCur(i)}>
                  {i+1}
                  {flags[q.id]&&(
                    <span className="ni-flag">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {/* Stem */}
        <div className="sp">
          <div className="shd">{cur+1}</div>
          <div className="sbody">
            <div className="stxt" onMouseUp={handleStemMouseUp}>{renderStem(q.stem,q.id)}</div>
          </div>
        </div>
        {/* Answer */}
        <div className="ap">
          <div className="ahd">
            <span>Answer</span>
            {practiceMode&&<span style={{fontSize:10,fontWeight:700,background:"rgba(46,125,50,.25)",color:"#c8e6c9",borderRadius:20,padding:"2px 9px",letterSpacing:".05em"}}>{bank?bank.label:"PRACTICE"}</span>}
          </div>
          <div className="flag-row">
            <span className="mb2">[1 mark]</span>
            <button className={`fsq${flags[q.id]?" fl":""}`} onClick={()=>setFlags(f=>({...f,[q.id]:!f[q.id]}))}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill={flags[q.id]?"currentColor":"none"} stroke="currentColor" strokeWidth="2.5"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
            </button>
          </div>
          <div className="ab2">
            {["A","B","C","D","E"].map(l=>{
              const isSubmittedQ=practiceMode&&submitted[q.id];
              const curAns=ans[q.id];
              let extraCls=""; let icon=null;
              if(isSubmittedQ){
                if(l===q.answer){extraCls=" cor";icon=Ic.check;}
                else if(l===curAns){extraCls=" inc";icon=Ic.x;}
              }
              const isSel=!isSubmittedQ&&curAns===l;
              return(
                <button key={l}
                  className={`ob${isSel?" sel":""}${extraCls}`}
                  onClick={()=>{if(isSubmittedQ)return;setAns(a=>({...a,[q.id]:l}));}}
                  disabled={isSubmittedQ}>
                  <span style={{flex:1}}>{q.options[l]}</span>
                  {icon&&<span className="oic">{icon}</span>}
                </button>
              );
            })}
            {practiceMode&&!submitted[q.id]&&(
              <button
                className="btn"
                style={{marginTop:8,width:"100%",justifyContent:"center",fontSize:14,padding:"11px 16px",minHeight:48,borderRadius:5,fontWeight:700,background:"#1a3a4a",color:"#fff"}}
                disabled={!ans[q.id]}
                onClick={()=>{if(ans[q.id])setSubmitted(s=>({...s,[q.id]:true}));}}>
                Submit answer
              </button>
            )}
            {practiceMode&&submitted[q.id]&&q.explanation&&(
              <div style={{margin:"10px 0 4px",background:darkMode?"#1a2838":"#eef4ff",border:`1.5px solid ${darkMode?"#2a4a6a":"#b3cef5"}`,borderRadius:5,padding:"13px 14px"}}>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em",color:"var(--teal)",marginBottom:7}}>Explanation</div>
                <div style={{fontSize:14,lineHeight:1.65,color:"var(--text)",whiteSpace:"pre-wrap"}}>{q.explanation}</div>
              </div>
            )}
            {bank&&submitted[q.id]&&bank.panel(q)}
          </div>
        </div>
      </div>
      {/* Finish confirmation modal */}
      {showFinish&&(()=>{
        const unanswered=questions.filter(q=>!ans[q.id]).length;
        return(
          <div className="finish-modal-overlay" onClick={e=>e.target===e.currentTarget&&setShowFinish(false)}>
            <div className="finish-modal">
              <div className="finish-modal-hdr">Ready to finish?</div>
              <div className="finish-modal-body">
                <p>You should click <em>Submit exam</em> below before closing the tab or window.</p>
                <strong>All of your answers have been submitted to the server.</strong>
                <p>You have <strong style={{display:"inline"}}>{unanswered}</strong> unanswered question{unanswered!==1?"s":""}.</p>
              </div>
              <div className="finish-modal-ft">
                <button className="finish-btn-continue" onClick={()=>setShowFinish(false)}>Continue exam</button>
                <button className="finish-btn-submit" onClick={()=>{setShowFinish(false);onFinish(ans,flags);}}>Submit exam</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
// ─────────────────────────────────────────────────────────────────────────────
function Results({ questions, answers, flags, onReturn, onLogout }) {
  const [view,setView]=useState("analytics"); // "analytics" | "review"

  // ── Core stats ──
  const total=questions.length;
  const correct=questions.filter(q=>answers[q.id]===q.answer).length;
  const incorrect=questions.filter(q=>answers[q.id]&&answers[q.id]!==q.answer).length;
  const unanswered=questions.filter(q=>!answers[q.id]).length;
  const pct=total>0?Math.round((correct/total)*100):0;
  const flagCount=Object.values(flags).filter(Boolean).length;

  // ── Difficulty breakdown ──
  function getDiff(q){const t=q.tags.find(t=>t.startsWith("difficulty-"));return t?t.split("-")[1]:"?";}
  const diffStats={};
  questions.forEach(q=>{
    const d=getDiff(q);
    if(!diffStats[d])diffStats[d]={total:0,correct:0};
    diffStats[d].total++;
    if(answers[q.id]===q.answer)diffStats[d].correct++;
  });

  // ── PBL breakdown ──
  const pblStats={};
  questions.forEach(q=>{
    const pbl=q.tags.find(t=>t.match(/^PBL-/i))||"Untagged";
    if(!pblStats[pbl])pblStats[pbl]={total:0,correct:0};
    pblStats[pbl].total++;
    if(answers[q.id]===q.answer)pblStats[pbl].correct++;
  });
  const pblSorted=Object.entries(pblStats).sort((a,b)=>{
    const pa=a[1].correct/a[1].total; const pb=b[1].correct/b[1].total;
    return pa-pb; // worst first
  });

  // ── LO breakdown ──
  const loStats={};
  questions.forEach(q=>{
    const lo=q.tags.find(t=>t.match(/^LO-/i))||"Untagged";
    if(!loStats[lo])loStats[lo]={total:0,correct:0};
    loStats[lo].total++;
    if(answers[q.id]===q.answer)loStats[lo].correct++;
  });
  const loSorted=Object.entries(loStats).sort((a,b)=>(a[1].correct/a[1].total)-(b[1].correct/b[1].total));

  // ── Topic tag breakdown (non-PBL, non-LO, non-difficulty) ──
  const topicStats={};
  questions.forEach(q=>{
    q.tags.filter(t=>!t.match(/^PBL-/i)&&!t.match(/^LO-/i)&&!t.startsWith("difficulty-")).forEach(t=>{
      if(!topicStats[t])topicStats[t]={total:0,correct:0};
      topicStats[t].total++;
      if(answers[q.id]===q.answer)topicStats[t].correct++;
    });
  });
  const topicSorted=Object.entries(topicStats).filter(([,v])=>v.total>=2).sort((a,b)=>(a[1].correct/a[1].total)-(b[1].correct/b[1].total));

  // ── Weak spots (below 60%) ──
  const weakPBL=pblSorted.filter(([,v])=>v.correct/v.total<0.6);
  const weakLO=loSorted.filter(([,v])=>v.correct/v.total<0.6&&v.total>=1);

  // ── Helper: coloured bar ──
  function Bar({pct,color}){
    const c=color||(pct>=70?"var(--green)":pct>=50?"var(--amber)":"var(--wrong)");
    return <div style={{height:8,borderRadius:4,background:"var(--border)",overflow:"hidden",flex:1}}>
      <div style={{height:"100%",width:`${pct}%`,background:c,borderRadius:4,transition:"width .4s"}}/>
    </div>;
  }

  function StatRow({label,correct,total}){
    const p=total>0?Math.round(correct/total*100):0;
    return <div style={{display:"flex",alignItems:"center",gap:10,padding:"7px 0",borderBottom:"1px solid var(--border)"}}>
      <span style={{fontSize:12,color:"var(--text)",flex:"0 0 160px",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{label}</span>
      <Bar pct={p}/>
      <span style={{fontSize:12,fontWeight:700,color:"var(--text)",minWidth:48,textAlign:"right"}}>{correct}/{total}</span>
      <span style={{fontSize:11,color:"var(--muted)",minWidth:36,textAlign:"right"}}>{p}%</span>
    </div>;
  }

  const avgDiff=()=>{
    const nums=questions.map(q=>parseInt(getDiff(q))).filter(n=>!isNaN(n));
    if(!nums.length)return "—";
    return (nums.reduce((a,b)=>a+b,0)/nums.length).toFixed(1);
  };

  // ── ANSWER REVIEW (existing behaviour) ──
  if(view==="review") return (
    <div className="rw">
      <style>{CSS}</style>
      <div style={{background:"var(--td)",color:"#fff",padding:"11px 22px",display:"flex",alignItems:"center",gap:12}}>
        <button className="ib" style={{color:"rgba(255,255,255,.7)"}} onClick={()=>setView("analytics")}>{Ic.prev}</button>
        <span style={{fontSize:10.5,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em"}}>Answer Review</span>
      </div>
      <div style={{overflowY:"auto",flex:1}}>
        <div className="rl">
          {questions.map((q,i)=>{
            const ua=answers[q.id];const ok=ua===q.answer;
            const st=!ua?"unanswered":ok?"correct":"incorrect";
            return(
              <div key={q.id} className="ri">
                <div className="rih">
                  <span className="riqn">Q{i+1}</span>
                  <span className={`rst ${st}`}>{st}</span>
                  {flags[q.id]&&<span style={{fontSize:9.5,color:"var(--amber)",fontWeight:700}}>⚑ Flagged</span>}
                  <span style={{marginLeft:"auto",display:"flex",gap:4,flexWrap:"wrap"}}>
                    {q.tags.map(t=><span key={t} className="qtag">{t}</span>)}
                  </span>
                </div>
                <div className="ristem">
                  {q.image&&<img src={q.image} alt="figure" style={{display:"block",maxWidth:"100%",height:"auto",marginBottom:8,borderRadius:4,border:"1px solid var(--border)"}}/>}
                  {q.stem}
                </div>
                <div className="riopts">
                  {["A","B","C","D","E"].map(l=>{
                    let cls="";
                    if(l===q.answer)cls="cor";
                    else if(l===ua&&!ok)cls="inc";
                    return(
                      <button key={l} disabled className={`ob${cls?" "+cls:""}`}>
                        <span className="olt">{l}</span>
                        <span style={{flex:1}}>{q.options[l]}</span>
                        {l===q.answer&&<span className="oic">{Ic.check}</span>}
                        {l===ua&&!ok&&<span className="oic">{Ic.x}</span>}
                      </button>
                    );
                  })}
                </div>
                {q.explanation&&<div className="riexp"><div className="riel">Explanation</div>{q.explanation}</div>}
              </div>
            );
          })}
        </div>
      </div>
      <div style={{padding:"16px",display:"flex",justifyContent:"center",gap:10,borderTop:"1px solid var(--border)"}}>
        <button className="btn bw" onClick={()=>setView("analytics")}>← Back to Analytics</button>
        <button className="btn bw" onClick={onLogout}>{Ic.logout} Log Out</button>
      </div>
    </div>
  );

  // ── ANALYTICS SCREEN ──
  return (
    <div className="rw">
      <style>{CSS}</style>
      <div style={{background:"var(--td)",color:"#fff",padding:"11px 22px",fontSize:10.5,fontWeight:700,textTransform:"uppercase",letterSpacing:".07em"}}>
        Exam Results — Performance Analysis
      </div>

      {/* Score banner */}
      <div className="rb" style={{flexWrap:"wrap",gap:24}}>
        <div className="rs"><div className="v">{correct}/{total}</div><div className="l">Score</div></div>
        <div className="rs"><div className="v">{pct}%</div><div className="l">Percentage</div></div>
        <div className="rs"><div className="v">{incorrect}</div><div className="l">Incorrect</div></div>
        <div className="rs"><div className="v">{unanswered}</div><div className="l">Unanswered</div></div>
        <div className="rs"><div className="v">{flagCount}</div><div className="l">Flagged</div></div>
        <div className="rs"><div className="v">{avgDiff()}</div><div className="l">Avg Difficulty</div></div>
      </div>

      <div style={{overflowY:"auto",flex:1,padding:"20px",display:"flex",flexDirection:"column",gap:16,maxWidth:960,margin:"0 auto",width:"100%"}}>

        {/* Weak spots callout */}
        {(weakPBL.length>0||weakLO.length>0)&&(
          <div style={{background:"#fff8f0",border:"1.5px solid #f5a623",borderRadius:6,padding:"14px 18px"}}>
            <div style={{fontSize:11,fontWeight:800,textTransform:"uppercase",letterSpacing:".07em",color:"#b07800",marginBottom:10}}>⚠ Priority Revision Areas (below 60%)</div>
            <div style={{display:"flex",gap:20,flexWrap:"wrap"}}>
              {weakPBL.length>0&&<div>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",color:"var(--muted)",marginBottom:6}}>PBL Blocks</div>
                {weakPBL.map(([k,v])=><div key={k} style={{fontSize:12,color:"var(--text)",marginBottom:3}}>
                  <strong>{k}</strong> — {Math.round(v.correct/v.total*100)}% ({v.correct}/{v.total})
                </div>)}
              </div>}
              {weakLO.length>0&&<div>
                <div style={{fontSize:10,fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",color:"var(--muted)",marginBottom:6}}>Learning Objectives</div>
                {weakLO.slice(0,10).map(([k,v])=><div key={k} style={{fontSize:12,color:"var(--text)",marginBottom:3}}>
                  <strong>{k}</strong> — {Math.round(v.correct/v.total*100)}% ({v.correct}/{v.total})
                </div>)}
                {weakLO.length>10&&<div style={{fontSize:11,color:"var(--muted)"}}>+{weakLO.length-10} more</div>}
              </div>}
            </div>
          </div>
        )}

        {/* Difficulty breakdown */}
        <div className="card">
          <div className="ch">Performance by Difficulty</div>
          <div style={{padding:"10px 16px"}}>
            {["1","2","3"].map(d=>{
              const s=diffStats[d];if(!s)return null;
              const p=Math.round(s.correct/s.total*100);
              return <StatRow key={d} label={`Difficulty ${d}`} correct={s.correct} total={s.total}/>;
            })}
            {!["1","2","3"].some(d=>diffStats[d])&&<div style={{fontSize:12,color:"var(--muted)",padding:"8px 0"}}>No difficulty tags found.</div>}
          </div>
        </div>

        {/* PBL breakdown */}
        {pblSorted.length>0&&(
          <div className="card">
            <div className="ch">Performance by PBL Block <span style={{fontWeight:400,fontSize:10,opacity:.7}}>(worst → best)</span></div>
            <div style={{padding:"10px 16px"}}>
              {pblSorted.map(([k,v])=><StatRow key={k} label={k} correct={v.correct} total={v.total}/>)}
            </div>
          </div>
        )}

        {/* LO breakdown */}
        {loSorted.length>0&&(
          <div className="card">
            <div className="ch">Performance by Learning Objective <span style={{fontWeight:400,fontSize:10,opacity:.7}}>(worst → best)</span></div>
            <div style={{padding:"10px 16px"}}>
              {loSorted.map(([k,v])=><StatRow key={k} label={k} correct={v.correct} total={v.total}/>)}
            </div>
          </div>
        )}

        {/* Topic tags */}
        {topicSorted.length>0&&(
          <div className="card">
            <div className="ch">Performance by Topic <span style={{fontWeight:400,fontSize:10,opacity:.7}}>(worst → best, min 2 questions)</span></div>
            <div style={{padding:"10px 16px"}}>
              {topicSorted.map(([k,v])=><StatRow key={k} label={k} correct={v.correct} total={v.total}/>)}
            </div>
          </div>
        )}
      </div>

      <div style={{padding:"16px",display:"flex",justifyContent:"center",gap:10,borderTop:"1px solid var(--border)",flexShrink:0}}>
        <button className="btn bw" onClick={onLogout}>{Ic.logout} Log Out</button>
        <button className="btn ba" onClick={()=>setView("review")}>Review Answers →</button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STUDENT LANDING
// ─────────────────────────────────────────────────────────────────────────────
function HomeChoice({ user, onPick, onLogout }) {
  return (
    <div className="sl-wrap">
      <style>{CSS}</style>
      <div className="lp-bg-fallback"/>
      <div className="lp-bg"/>
      <div className="sl-card">
        <div className="sl-card-hdr"><div className="lp-logo">ammo/<em>assess</em></div></div>
        <div className="sl-body">
          <div className="sl-user-banner"><strong>You are logged in as user {user.uid}</strong></div>
          <div className="sl-actions">
            <button className="lp-btn" onClick={()=>onPick("student")}>Exams</button>
            <button className="lp-btn" onClick={()=>onPick("qbank")}>Qbank</button>
            <button className="lp-btn" style={{background:"rgb(0,30,53)",borderColor:"rgb(0,30,53)"}} onClick={onLogout}>Logout</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function StudentLanding({ user, exams, onPrepare, onStart, onHome, onLogout }) {
  const [pin,setPin]=useState("");
  const [loadingQs,setLoadingQs]=useState(false);

  const isAdmin=user.role==="admin";
  const [chosen,setChosen]=useState("");
  const assignedExam=exams.find(e=>e.id===(isAdmin?chosen:user.assignedExam||""))||null;

  function beginExam() {
    if(!assignedExam||loadingQs) return;
    onPrepare();
    setLoadingQs(true);
    dbLoadQuestions()
      .then(qs=>{
        const ordered=assignedExam.questionIds.map(id=>qs.find(q=>q.id===id)).filter(Boolean);
        onStart(ordered, assignedExam.duration*60, assignedExam.name, assignedExam.id, assignedExam.practiceMode||false);
      })
      .catch(e=>alert("Failed to load questions: "+e.message))
      .finally(()=>setLoadingQs(false));
  }

  useEffect(()=>{
    if(!assignedExam||isAdmin) return;
    const t=setTimeout(beginExam, 5500);
    return ()=>clearTimeout(t);
  },[assignedExam?.id]);

  return (
    <div className="sl-wrap">
      <style>{CSS}</style>
      <div className="lp-bg-fallback"/>
      <div className="lp-bg"/>
      <div className="lp-ver">p1b-1.14</div>
      <div className="sl-card">
        <div className="sl-card-hdr">
          <div className="lp-logo">ammo/<em>assess</em></div>
        </div>
        <div className="sl-body">
          <div className="sl-user-banner">
            <strong>You are logged in as user {user.uid}</strong>
            <span>If this is not you, please log out and log back in with your provided user ID</span>
          </div>
          <div className="sl-wait">{isAdmin?"Choose an exam, then press Start":assignedExam?"Please wait, you will be automatically connected when your exam is opened":"No exam has been assigned to your account"}</div>
          <div className="sl-f">
            <label>Choose exam</label>
            <select value={assignedExam?.id||""} disabled={!isAdmin} onChange={e=>setChosen(e.target.value)}>
              {isAdmin
                ?<><option value="">— Choose an exam —</option>{exams.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</>
                :assignedExam
                  ?<option value={assignedExam.id}>{assignedExam.name}</option>
                  :<option value="">— No exam assigned —</option>}
            </select>
          </div>
          <div className="sl-f">
            <label>Offline PIN</label>
            <input type="password" value={pin} onChange={e=>setPin(e.target.value)} placeholder=""/>
          </div>
          <div className="sl-actions">
            {isAdmin&&<button className="lp-btn" disabled={!assignedExam||loadingQs} onClick={beginExam}>Start exam</button>}
            <button className="lp-btn" onClick={onHome}>Home</button>
            <button className="lp-btn" style={{background:"rgb(0,30,53)",borderColor:"rgb(0,30,53)"}} onClick={onLogout}>
              Logout
            </button>
          </div>
        </div>
        <div className="sl-storage">30MB storage used of 296,631MB available</div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ROOT
// ─────────────────────────────────────────────────────────────────────────────
export default function App() {
  const existingSession = getSession();
  const [user,setUser]=useState(existingSession);
  const [screen,setScreen]=useState(existingSession?"home":"login");
  const [examQs,setExamQs]=useState([]);
  const [examTime,setExamTime]=useState(0);
  const [examMeta,setExamMeta]=useState({name:"",id:""});
  const [examStartTime,setExamStartTime]=useState(null);
  const [results,setResults]=useState(null);
  const [studentExam,setStudentExam]=useState(null);
  const [loadingExam,setLoadingExam]=useState(false);
  const [examDataReady,setExamDataReady]=useState(false);

  // Load exams whenever the student screen opens
  useEffect(()=>{
    if(!user||screen!=="student") return;
    setLoadingExam(true);
    dbLoadExams()
      .then(exs=>{ setStudentExam(exs); })
      .catch(e=>alert("Failed to load exams: "+e.message))
      .finally(()=>setLoadingExam(false));
  },[user,screen]);

  function login(u){setUser(u);setScreen("home");}
  function logout(){signOut();setUser(null);setScreen("login");setResults(null);setStudentExam(null);}
  function prepareExam(){setExamDataReady(false);setScreen("loading");}
  function startExam(qs,time,name="",id="",practiceMode=false){
    setExamQs(shuffle(qs));setExamTime(time);
    setExamMeta({name,id,practiceMode});setExamStartTime(Date.now());
    setExamDataReady(true);
  }
  function finish(a,f){
    // Build result record
    const total=examQs.length;
    const correct=examQs.filter(q=>a[q.id]===q.answer).length;
    const pct=Math.round((correct/total)*100);
    const timeTaken=examStartTime?Math.round((Date.now()-examStartTime)/1000):0;
    const breakdown=examQs.map(q=>({
      stem:q.stem,
      answer:q.answer,
      given:a[q.id]||null,
      correct:a[q.id]===q.answer,
      flagged:!!f[q.id],
      tags:q.tags||[],
    }));
    const record={
      uid:user?.uid||"unknown",
      examId:examMeta.id,
      examName:examMeta.name,
      score:correct,
      total,
      pct,
      timeTaken,
      date:new Date().toLocaleDateString("en-AU",{day:"numeric",month:"short",year:"numeric"}),
      breakdown,
    };
    // Save to Supabase (fire and forget — don't block results screen)
    dbSaveResult(record).catch(e=>console.warn("Result save failed:",e.message));
    setResults({a,f});
    setScreen("results");
  }
  function returnHome(){setResults(null);setScreen("student");}
  function home(){setScreen("home");}

  if(screen==="login") return <LoginPage onLogin={login}/>;
  if(screen==="home") return user.role==="admin"
    ? <AdminHome user={user} sbFetch={sbFetch} baseCss={CSS} onPick={setScreen} onLogout={logout}/>
    : <HomeChoice user={user} onPick={setScreen} onLogout={logout}/>;
  if(screen==="qbank") return <Qbank api={{sbFetch,sbFetchAll}} shuffle={shuffle} baseCss={CSS} ExamScreen={ExamMode} username={user?.uid||""} onExit={home}/>;
  if(screen==="admin") return <AdminShell user={user} onLogout={logout} onHome={home}/>;

  if(screen==="student") {
    if(loadingExam) return (
      <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:"#001c2f",gap:10,fontSize:14,color:"rgba(255,255,255,.6)"}}>
        <style>{CSS}</style>Loading…
      </div>
    );
    const allExams=studentExam||[];
    return <StudentLanding user={user} exams={allExams} onPrepare={prepareExam} onStart={startExam} onHome={home} onLogout={logout}/>;
  }

  if(screen==="loading") return <LoadingScreen dataReady={examDataReady} onReady={()=>setScreen("exam")}/>;
  if(screen==="exam") return <ExamMode questions={examQs} totalTime={examTime} username={user?.uid||""} onFinish={finish} onExit={returnHome} practiceMode={examMeta.practiceMode||false}/>;
  if(screen==="results") return <Results questions={examQs} answers={results.a} flags={results.f} onReturn={returnHome} onLogout={logout}/>;
  return null;
}
