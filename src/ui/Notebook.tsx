import React,{useEffect,useRef,useState} from 'react';
import type {Project} from '../core/model';
import {entrySchema,type NotebookSourceRef} from '../core/notebook';
import {notebookSources} from '../core/notebook-source';
import {NotebookManager} from './NotebookManager';
import {ClassNotebook} from './ClassNotebook';
import type {NotebookEntry} from '../core/notebook';
import {invoke} from './api';
import './notebook.css';
import {notebookSelectionRef,notebookSelectionText} from './notebook-selection';
export function Notebook({project:p,screen='teach'}:{project:Project|null;screen?:string}){
 const notebookMenu=useRef<HTMLDetailsElement>(null);
 const [classOpen,setClassOpen]=useState(false);
 const [open,setOpen]=useState(false),[items,setItems]=useState<NotebookEntry[]>([]),[qid,setQid]=useState(''),[selection,setSelection]=useState({text:'',context:'',sourceRef:undefined as NotebookSourceRef|undefined}),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[last,setLast]=useState('');
 useEffect(()=>{setSelection({text:'',context:'',sourceRef:undefined as NotebookSourceRef|undefined});setQid('');setMessage('');setLast('');},[p?.id,screen]);
 useEffect(()=>{let selectedNode:Element|null=null;let selectedContext='';const clear=()=>{selectedNode=null;setSelection({text:'',context:'',sourceRef:undefined as NotebookSourceRef|undefined});};const observer=new MutationObserver(()=>{if(selectedNode&&(!selectedNode.isConnected||selectedNode.textContent!==selectedContext))clear();});const root=document.getElementById('root');if(root)observer.observe(root,{subtree:true,childList:true,characterData:true});const capture=()=>{const s=window.getSelection();if(!s||s.isCollapsed)return;const node=s.anchorNode?.parentElement,end=s.focusNode?.parentElement;if(!node||!end||node.closest('.notebook-tools')||end.closest('.notebook-tools')||node.closest('textarea,input'))return;const container=node.closest('.q-card,.lesson-entry,.ppt-slide-block,article,.zh-workspace');if(!container||!container.contains(end))return;const text=notebookSelectionText(s);if(text){selectedNode=container;selectedContext=container.textContent||'';const sourceRef=notebookSelectionRef(node);setSelection({text,context:selectedContext,sourceRef:Object.keys(sourceRef).length?sourceRef:undefined});}};document.addEventListener('mouseup',capture);document.addEventListener('keyup',capture);return()=>{observer.disconnect();document.removeEventListener('mouseup',capture);document.removeEventListener('keyup',capture);};},[]);
 const questions=p?notebookSources(p):[];
 async function run(fn:()=>Promise<void>){setBusy(true);setMessage('');try{await fn();}catch(e){setMessage('操作失败：'+(e instanceof Error?e.message:String(e)));}finally{setBusy(false);}}
 async function collect(kind:'question'|'excerpt'){if(!p)return;const q=questions.find(q=>q.id===qid);if(kind==='question'&&!q)return;const entry=entrySchema.parse({id:crypto.randomUUID(),createdAt:new Date().toISOString(),projectId:p.id,projectTitle:p.title,subject:p.subject,kind,title:kind==='question'?q!.title:selection.text.slice(0,40),text:kind==='question'?q!.text:selection.text,context:kind==='question'?q!.context:selection.context,...(kind==='question'?{sourceId:q!.id,studentText:q!.studentText,material:q!.material,answer:q!.answer,images:q!.images,reviewed:q!.reviewed}:{sourceRef:selection.sourceRef})});await invoke('notebook-add',entry);setLast(entry.id);setMessage('已保存到错题本');if(open)setItems(await invoke('notebook-list',true));}
 useEffect(()=>{if(qid&&!questions.some(q=>q.id===qid))setQid('');},[p,qid]);
 return <aside className="notebook-tools" aria-label="错题本">
 <details ref={notebookMenu} className="notebook-menu"><summary>错题本</summary>
 <div className="notebook-bar" style={open?{display:"none"}:undefined}><button onClick={()=>{
   const menu=notebookMenu.current;
   if(menu){menu.open=false;menu.querySelector('summary')?.focus({preventScroll:true});}
   setClassOpen(true);
 }}>{p?'录入班级成绩':'班级错题本'}</button>{p&&<><select aria-label="选择要收录的题目" value={qid} onChange={e=>setQid(e.target.value)}><option value="">选择题目</option>{questions.map(q=><option key={q.id} value={q.id}>{q.title}</option>)}</select><button disabled={busy||!qid} onClick={()=>void run(()=>collect('question'))}>收录整题</button><button title={selection.text||'先用鼠标选中讲解正文中的文字'} disabled={busy||!selection.text} onClick={()=>void run(()=>collect('excerpt'))}>收录选中文字{selection.text?'（'+selection.text.length+'字）':''}</button></>}<button disabled={busy} onClick={()=>void run(async()=>{setItems(await invoke('notebook-list',true));setOpen(!open);})}>{open?'收起错题本':'管理错题本'}</button>{last&&<button disabled={busy} onClick={()=>void run(async()=>{await invoke('notebook-remove',last);setLast('');setMessage('已撤销本次收录');if(open)setItems(await invoke('notebook-list',true));})}>撤销本次收录</button>}</div>{message&&!open&&<p role="status">{message}</p>}</details>{classOpen&&<ClassNotebook project={p} onClose={()=>setClassOpen(false)}/>} {open&&<NotebookManager items={items} onItems={setItems} onClose={()=>setOpen(false)}/>}</aside>;
}
