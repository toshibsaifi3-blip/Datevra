import {useCallback,useEffect,useRef,useState} from "react";
import {Film,Ticket,Clock3,CheckCircle2,AlertCircle,BadgeCheck,XCircle,ExternalLink} from "lucide-react";
import {useAuth} from "../../context/AuthContext";
import {getSupabase} from "../../lib/supabase";
import KingMovieTicketCard from "../../components/KingMovieTicketCard";
import KingMovieTicketRevealOverlay from "../../components/KingMovieTicketRevealOverlay";
import {isTicketIssued,markTicketRevealSeen,sanitizeExternalTicketUrl,shouldAutoPlayTicketReveal,type MovieTicketRequestRecord} from "../../lib/movieTicket";
const STATES=["Andhra Pradesh","Arunachal Pradesh","Assam","Bihar","Chhattisgarh","Goa","Gujarat","Haryana","Himachal Pradesh","Jharkhand","Karnataka","Kerala","Madhya Pradesh","Maharashtra","Manipur","Meghalaya","Mizoram","Nagaland","Odisha","Punjab","Rajasthan","Sikkim","Tamil Nadu","Telangana","Tripura","Uttar Pradesh","Uttarakhand","West Bengal","Delhi","Jammu and Kashmir","Ladakh","Puducherry","Chandigarh","Andaman and Nicobar Islands","Lakshadweep","Dadra and Nagar Haveli and Daman and Diu"];
const labels={pending:"Pending review",approved:"Approved",rejected:"Not approved",ticket_sent:"Ticket confirmed"};
export default function FreeMovieTicket(){
 const {user,session}=useAuth(),sb=getSupabase();
 const [rows,setRows]=useState<MovieTicketRequestRecord[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[ok,setOk]=useState(false);
 const [revealOpen,setRevealOpen]=useState(false);
 const [name,setName]=useState(""),[phone,setPhone]=useState(user?.phone??""),[email,setEmail]=useState(user?.email??""),[state,setState]=useState("");
 const autoCheckedKeyRef=useRef<string|null>(null);
 useEffect(()=>{setName([user?.firstName,user?.lastName].filter(Boolean).join(" "));setPhone(user?.phone??"");setEmail(user?.email??"");},[user]);
 const load=useCallback(async()=>{if(!sb||!session?.userId){setLoading(false);return;}const {data,error}=await sb.from("movie_ticket_requests").select("*").eq("user_id",session.userId).order("created_at",{ascending:false});if(error)setError(error.message);else setRows((data??[]) as MovieTicketRequestRecord[]);setLoading(false);},[sb,session?.userId]);
 useEffect(()=>{void load();if(!sb||!session?.userId)return;const ch=sb.channel(`member-movie-ticket-${session.userId}`).on("postgres_changes",{event:"*",schema:"public",table:"movie_ticket_requests",filter:`user_id=eq.${session.userId}`},()=>void load()).subscribe();return()=>{void sb.removeChannel(ch);};},[load,sb,session?.userId]);
 const active=rows.some(r=>r.status==="pending"||r.status==="approved");
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setError("");setOk(false);if(!sb||!session?.userId){setError("Please sign in again.");return;}setBusy(true);const {data,error}=await sb.from("movie_ticket_requests").insert({user_id:session.userId,event_slug:"king-movie-ticket",event_title:"KING",full_name:name.trim(),phone:phone.trim(),email:email.trim(),state}).select("*").single();setBusy(false);if(error){setError(error.code==="23505"?"You already have an active request. Check its status below.":error.message);return;}setRows(p=>[data as MovieTicketRequestRecord,...p.filter(x=>x.id!==(data as MovieTicketRequestRecord).id)]);setOk(true);};
 const latest=rows[0];
 const latestIssued=isTicketIssued(latest);
 const fallbackExternalUrl=latest?sanitizeExternalTicketUrl(latest.ticket_url):null;
 // Auto-play cinematic reveal strictly once per issued ticket when first presented (zero DB writes)
 useEffect(()=>{
  if(loading||!latest||!latestIssued||!session?.userId)return;
  const checkKey=`${session.userId}:${latest.id}:${latest.ticket_qr_token??latest.ticket_reference??""}`;
  if(autoCheckedKeyRef.current===checkKey)return;
  autoCheckedKeyRef.current=checkKey;
  if(shouldAutoPlayTicketReveal(session.userId,latest)){
   markTicketRevealSeen(session.userId,latest);
   setRevealOpen(true);
  }
 },[loading,latest,latestIssued,session?.userId]);
 return <div className="max-w-6xl mx-auto space-y-7 pb-24 sm:pb-10">
 <KingMovieTicketRevealOverlay open={revealOpen&&latestIssued} request={latest??null} onComplete={()=>setRevealOpen(false)}/>
 <section className="relative overflow-hidden rounded-[2rem] border border-rosegold/30 bg-[#130a19] min-h-[300px] flex items-end"><div className="absolute inset-0 bg-[radial-gradient(ellipse_at_80%_20%,rgba(183,91,124,.35),transparent_45%),linear-gradient(115deg,#100817,#28101e_60%,#100817)]"/><div className="relative p-7 sm:p-10 max-w-xl"><p className="text-xs uppercase tracking-[.3em] text-champagne">Exclusive for Datevra family</p><h1 className="font-display text-4xl sm:text-5xl mt-3 text-ivory">Get a <i className="text-rosegold">Free</i><br/>Movie Ticket</h1><p className="text-ivory-dim mt-3">Watch Shah Rukh Khan in <b className="text-champagne">KING</b> — on us. Limited seats. Submit a request for review.</p><a href="#claim-ticket" className="inline-flex mt-6 rounded-full px-6 py-3 btn-gold text-sm font-semibold">Claim your ticket →</a></div><Film className="absolute right-8 top-8 text-rosegold/50" size={76}/></section>
 <div className="grid md:grid-cols-3 gap-3">{[["Ticket benefit","Complimentary KING movie ticket"],["For Datevra members","Exclusive member request"],["Limited availability","Subject to approval and seats"]].map(([a,b])=><div key={a} className="glass rounded-2xl p-4"><p className="text-xs text-rosegold uppercase">{a}</p><p className="text-sm text-ivory mt-2">{b}</p></div>)}</div>
 <section id="claim-ticket" className={`grid gap-5 items-start ${latestIssued?"lg:grid-cols-[0.82fr_1.18fr]":"lg:grid-cols-[1fr_.85fr]"}`}>
 <form onSubmit={submit} className="glass-strong rounded-3xl p-5 sm:p-7 space-y-4"><div><p className="text-xs uppercase tracking-[.25em] text-rosegold">Request form</p><h2 className="font-display text-2xl text-ivory mt-1">Claim your free ticket</h2><p className="text-xs text-mist mt-1">Submission is a request, not a confirmed ticket.</p></div>
 {([["Full name",name,setName,"text"],["Phone number",phone,setPhone,"tel"],["Email address",email,setEmail,"email"]] as const).map(([label,value,set,type])=><label key={label} className="block text-sm text-ivory-dim">{label}<input required type={type} value={value} onChange={e=>set(e.target.value)} maxLength={label==="Email address"?254:100} className="mt-1 w-full input-lux rounded-xl px-4 py-3"/></label>)}
 <label className="block text-sm text-ivory-dim">State<select required value={state} onChange={e=>setState(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-4 py-3 bg-[#160d20]"><option value="">Select your state</option>{STATES.map(s=><option key={s}>{s}</option>)}</select></label>
 {error&&<p role="alert" className="text-sm text-rose-300 flex gap-2"><AlertCircle size={18}/>{error}</p>}{ok&&<p className="text-sm text-emerald-300 flex gap-2"><CheckCircle2 size={18}/>Request submitted. Track it in the panel beside this form.</p>}
 <button disabled={busy||active} className="w-full btn-gold rounded-full py-3 font-semibold disabled:opacity-50">{busy?"Submitting…":active?"Request already under review":"Submit request →"}</button></form>
 <div className="space-y-4 min-w-0">
 {loading?<div className="glass rounded-3xl p-5 sm:p-7 space-y-4"><div className="flex items-center gap-3"><Ticket className="text-rosegold" size={28}/><h2 className="font-display text-xl text-ivory">Your request status</h2></div><p className="text-sm text-mist">Loading…</p></div>:latestIssued&&latest?<div className="space-y-3"><div className="flex items-center justify-between gap-2 px-1"><div className="flex items-center gap-2.5"><Ticket className="text-rosegold" size={22}/><h2 className="font-display text-xl text-ivory">Your digital pass</h2></div><span className="text-xs text-emerald-300 font-medium">{labels[latest.status]}</span></div><KingMovieTicketCard request={latest} notchBgClassName="bg-[#160b14]" onReplayReveal={()=>setRevealOpen(true)}/></div>:<div className="glass rounded-3xl p-5 sm:p-7 space-y-4"><div className="flex items-center gap-3"><Ticket className="text-rosegold" size={28}/><h2 className="font-display text-xl text-ivory">Your request status</h2></div>
 {latest?<div className="rounded-2xl border border-white/10 p-4 space-y-3"><div className="flex flex-wrap justify-between gap-2"><b className="text-ivory">{latest.event_title} · Movie ticket</b><span className={`text-xs font-medium ${latest.status==="rejected"?"text-rose-300":latest.status==="approved"?"text-sky-300":latest.status==="ticket_sent"?"text-emerald-300":"text-champagne"}`}>{labels[latest.status]}</span></div><p className="text-xs text-mist">Submitted {new Date(latest.created_at).toLocaleString("en-IN")}</p>
 {latest.status==="pending"&&<p className="text-sm text-ivory-dim flex items-start gap-2"><Clock3 size={16} className="shrink-0 mt-0.5 text-champagne"/>Your request is under manual review. Ticket details will appear here once approved and issued.</p>}
 {latest.status==="approved"&&<p className="text-sm text-sky-200 flex items-start gap-2"><BadgeCheck size={16} className="shrink-0 mt-0.5 text-sky-300"/>Your request has been approved! Your digital movie ticket and QR pass will appear here once our team finishes issuing your seat details.</p>}
 {latest.status==="rejected"&&<p className="text-sm text-rose-200 flex items-start gap-2"><XCircle size={16} className="shrink-0 mt-0.5 text-rose-300"/>This request was not approved.</p>}
 {latest.status==="ticket_sent"&&!latestIssued&&<div className="text-sm text-ivory-dim space-y-1.5"><p className="text-emerald-300 font-medium">Ticket issuance in progress.</p>{latest.venue&&<p>Venue: {latest.venue}</p>}{latest.show_date&&<p>Date: {latest.show_date}{latest.show_time?` · ${latest.show_time}`:""}</p>}{latest.ticket_reference&&<p>Reference: {latest.ticket_reference}</p>}{fallbackExternalUrl&&<a className="inline-flex items-center gap-1.5 text-champagne underline mt-1" href={fallbackExternalUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>Open original ticket</a>}<p className="text-xs text-mist pt-1">Your digital pass card will unlock automatically once all booking details are finalised.</p></div>}
 {latest.admin_note&&<p className="text-sm text-ivory-dim border-t border-white/10 pt-2.5">{latest.admin_note}</p>}</div>:<p className="text-sm text-mist">No request yet. Complete the form to request your ticket.</p>}
 <p className="text-xs text-mist flex gap-2"><Clock3 size={16} className="shrink-0"/>Our team reviews requests manually. Ticket details appear here after issuance.</p></div>}
 </div></section></div>;
}