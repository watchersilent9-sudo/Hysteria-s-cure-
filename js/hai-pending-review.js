/* Final-review queue. Approve publishes; reject archives. */
import {auth,database} from "./firebase-client.js";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";
import {ref,onValue,push,update} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";

const ADMIN_UID="RtaLjBtKSUgRnWB7ag06CLRCStM2";
let admin=null,queue={},stop=null,busyIds=new Set();

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({
 '&':'&amp;',
 '<':'&lt;',
 '>':'&gt;',
 '"':'&quot;',
 "'":'&#39;'
}[c]));

const style=document.createElement('style');
style.textContent=`
#hai-final-review{
 margin:24px 0;
 padding:18px;
 border:1px solid var(--qb-line);
 border-radius:var(--qb-radius);
 background:var(--qb-panel)
}
#hai-final-review .item{
 padding:14px;
 margin:12px 0;
 border:1px solid var(--qb-line);
 border-radius:13px
}
#hai-final-review textarea,
#hai-final-review input,
#hai-final-review select{
 width:100%;
 margin:5px 0 10px;
 padding:10px;
 background:rgba(5,8,15,.42);
 color:var(--qb-text);
 border:1px solid var(--qb-line);
 border-radius:10px;
 font:inherit;
 font-size:12px
}
#hai-final-review textarea{
 min-height:70px;
 resize:vertical
}
#hai-final-review .opts{
 display:grid;
 grid-template-columns:1fr 1fr;
 gap:8px
}
#hai-final-review .actions{
 display:flex;
 gap:8px;
 flex-wrap:wrap
}
#hai-final-review .meta{
 font-size:11px;
 color:var(--qb-muted);
 line-height:1.6
}
@media(max-width:560px){
 #hai-final-review .opts{
  grid-template-columns:1fr
 }
}
`;
document.head.append(style);

const panel=document.createElement('section');
panel.id='hai-final-review';
panel.hidden=true;

panel.innerHTML=`
<h2>Final Approval Queue</h2>

<p>
 Questions here are not visible to students.
 Approve only after checking accuracy, options and explanation.
</p>

<p id="final-count" class="meta"></p>

<div class="actions" style="margin:10px 0 14px">
 <button class="btn btn-primary bulk-approve" type="button">
  Approve All Questions
 </button>
</div>

<div id="final-list"></div>
`;

const workspace=document.querySelector('.workspace');

if(workspace){
 workspace.insertAdjacentElement('beforebegin',panel);
}else{
 document.querySelector('.page')?.append(panel);
}

const list=panel.querySelector('#final-list');
const count=panel.querySelector('#final-count');
const bulkButton=panel.querySelector('.bulk-approve');


function render(){

 const entries=Object.entries(queue)
  .filter(([_,q])=>q&&q.reviewStatus==='pending_review')
  .sort((a,b)=>Number(b.submittedAt||0)-Number(a.submittedAt||0));

 count.textContent=`${entries.length} question(s) waiting for final approval.`;

 bulkButton.disabled=!entries.length;

 if(!entries.length){
  list.innerHTML='<div class="empty-list">The final review queue is empty.</div>';
  return;
 }

 list.innerHTML=entries.map(([id,q])=>`
 <article class="item" data-id="${esc(id)}">

  <p class="meta">
   ${esc(q.subject||'Subject')} ·
   ${esc(q.topic||'Topic')} ·
   Difficulty ${esc(q.difficulty||'?')}/7 ·
   Submitted by ${esc(q.createdBy||'unknown')}
   <br>
   ${
    (q.qualityIssues||[]).length
     ? `<strong>Quality warnings:</strong> ${esc(q.qualityIssues.join(' · '))}`
     : 'No automatic quality warnings.'
   }
  </p>

  <label>Question</label>
  <textarea class="q">${esc(q.question||'')}</textarea>

  <label>Options</label>

  <div class="opts">
   ${[0,1,2,3].map(i=>`
    <textarea class="opt" data-i="${i}">${esc(q.options?.[i]||'')}</textarea>
   `).join('')}
  </div>

  <label>Correct answer</label>

  <select class="answer">
   ${['A','B','C','D'].map((l,i)=>`
    <option value="${i}" ${Number(q.answerIndex)===i?'selected':''}>
     ${l}
    </option>
   `).join('')}
  </select>

  <p class="meta">
   <strong>HAI explanation status:</strong>
   ${esc(q.explanationStatus||'not recorded')}

   ${
    q.explanationProvider
     ? ` · Provider: ${esc(q.explanationProvider)}
        · Model: ${esc(q.explanationModel||'unknown')}
        · Confidence: ${esc(q.explanationConfidence||'unknown')}`
     : ' · No HAI metadata'
   }

   ${
    q.explanationStatus==='needs_review'
     ? '<br><strong>Attention:</strong> HAI flagged this explanation for manual review. Check it before publishing.'
     : ''
   }
  </p>

  <label>Explanation</label>

  <textarea class="explanation">${esc(
   q.suggestedExplanation||q.explanation||''
  )}</textarea>

  <label>Difficulty</label>

  <input
   class="difficulty"
   type="number"
   min="1"
   max="7"
   value="${esc(q.difficulty||1)}"
  >

  <div class="actions">
   <button class="btn save" type="button">
    Save corrections
   </button>

   <button class="btn btn-primary approve" type="button">
    Approve & publish
   </button>

   <button class="btn btn-danger reject" type="button">
    Reject
   </button>
  </div>

 </article>
 `).join('');


 // SAVE CORRECTIONS

 list.querySelectorAll('.save').forEach(b=>
  b.addEventListener('click',async()=>{

   if(!admin)return;

   const c=b.closest('[data-id]');
   const id=c.dataset.id;

   const opts=[...c.querySelectorAll('.opt')]
    .sort((a,b)=>Number(a.dataset.i)-Number(b.dataset.i))
    .map(x=>x.value.trim());

   const data={
    question:c.querySelector('.q').value.trim(),
    options:opts,
    answerIndex:Number(c.querySelector('.answer').value),
    explanation:c.querySelector('.explanation').value.trim(),
    suggestedExplanation:null,

    explanationStatus:
     queue[id].explanationStatus==='needs_review'
      ? 'reviewed'
      : queue[id].explanationStatus,

    explanationReviewedAt:
     queue[id].explanationStatus==='needs_review'
      ? Date.now()
      : (queue[id].explanationReviewedAt||null),

    explanationReviewedBy:
     queue[id].explanationStatus==='needs_review'
      ? admin.uid
      : (queue[id].explanationReviewedBy||null),

    difficulty:Number(c.querySelector('.difficulty').value),
    updatedAt:Date.now(),
    reviewStatus:'pending_review',
    verified:false
   };

   if(
    !data.question||
    opts.length!==4||
    opts.some(x=>!x)||
    !data.explanation||
    data.difficulty<1||
    data.difficulty>7
   ){
    alert('Complete all fields and options before saving.');
    return;
   }

   b.disabled=true;

   try{
    await update(ref(database,`pendingQuestions/${id}`),data);

    alert(
     'Corrections saved. Question still awaits final approval.'
    );

   }catch(e){
    alert('Save failed: '+e.message);

   }finally{
    b.disabled=false;
   }

  })
 );


 // INDIVIDUAL APPROVAL

 list.querySelectorAll('.approve').forEach(b=>
  b.addEventListener('click',async()=>{

   if(!admin)return;

   const c=b.closest('[data-id]');
   const id=c.dataset.id;

   if(busyIds.has(id))return;

   const q=queue[id];
   if(!q)return;

   busyIds.add(id);
   b.disabled=true;

   try{

    const options=[...c.querySelectorAll('.opt')]
     .sort((a,b)=>Number(a.dataset.i)-Number(b.dataset.i))
     .map(x=>x.value.trim());

    const publishedId=push(ref(database,'questionBank')).key;
    const now=Date.now();

    const data={
     ...q,

     question:c.querySelector('.q').value.trim(),
     options,
     answerIndex:Number(c.querySelector('.answer').value),
     explanation:c.querySelector('.explanation').value.trim(),
     suggestedExplanation:null,

     explanationStatus:
      q.explanationStatus==='needs_review'
       ? 'reviewed'
       : q.explanationStatus,

     explanationReviewedAt:
      q.explanationStatus==='needs_review'
       ? now
       : (q.explanationReviewedAt||null),

     explanationReviewedBy:
      q.explanationStatus==='needs_review'
       ? admin.uid
       : (q.explanationReviewedBy||null),

     difficulty:Number(c.querySelector('.difficulty').value),

     id:publishedId,
     verified:true,
     reviewStatus:'published',
     approvedAt:now,
     approvedBy:admin.uid,
     updatedAt:now
    };

    if(
     !data.question||
     options.length!==4||
     options.some(x=>!x)||
     !data.explanation||
     data.difficulty<1||
     data.difficulty>7
    ){
     throw new Error('Please correct incomplete fields first.');
    }

    const patch={
     [`questionBank/${publishedId}`]:data,

     [`pendingQuestions/${id}`]:null,

     [`publishedReviewLog/${id}`]:{
      queueId:id,
      publishedQuestionId:publishedId,
      publishedAt:now,
      publishedBy:admin.uid,
      sourceDraftId:q.sourceDraftId||null,
      question:data.question
     }
    };

    await update(ref(database),patch);

    alert(
     'Approved and published. It is now available in the student question bank.'
    );

   }catch(e){
    alert('Publish failed: '+e.message);

   }finally{
    busyIds.delete(id);
    b.disabled=false;
   }

  })
 );


 // REJECT QUESTION

 list.querySelectorAll('.reject').forEach(b=>
  b.addEventListener('click',async()=>{

   if(!admin)return;

   const id=b.closest('[data-id]').dataset.id;

   if(!confirm('Reject this question and archive it?'))return;

   try{

    const now=Date.now();

    await update(ref(database),{
     [`rejectedQuestions/${id}`]:{
      ...queue[id],
      status:'rejected',
      rejectedAt:now,
      rejectedBy:admin.uid
     },

     [`pendingQuestions/${id}`]:null
    });

    alert('Question rejected and archived.');

   }catch(e){
    alert('Reject failed: '+e.message);
   }

  })
 );

}


// APPROVE ALL QUESTIONS

bulkButton.addEventListener('click',async()=>{

 if(!admin||bulkButton.disabled)return;

 const cards=[...list.querySelectorAll('[data-id]')];

 const patch={};

 let ready=0;
 let invalid=0;
 let flagged=0;

 const now=Date.now();

 for(const c of cards){

  const id=c.dataset.id;
  const q=queue[id];

  if(!q||q.reviewStatus!=='pending_review')continue;

  /*
   * HAI-flagged explanations must be reviewed individually.
   * Bulk approval cannot bypass this warning.
   */

  if(q.explanationStatus==='needs_review'){
   flagged++;
   continue;
  }

  const options=[...c.querySelectorAll('.opt')]
   .sort((a,b)=>Number(a.dataset.i)-Number(b.dataset.i))
   .map(x=>x.value.trim());

  const question=c.querySelector('.q').value.trim();

  const answerIndex=Number(
   c.querySelector('.answer').value
  );

  const explanation=c.querySelector('.explanation').value.trim();

  const difficulty=Number(
   c.querySelector('.difficulty').value
  );

  if(
   !question||
   options.length!==4||
   options.some(x=>!x)||
   !Number.isInteger(answerIndex)||
   answerIndex<0||
   answerIndex>3||
   !explanation||
   !Number.isInteger(difficulty)||
   difficulty<1||
   difficulty>7
  ){
   invalid++;
   continue;
  }

  const publishedId=push(
   ref(database,'questionBank')
  ).key;

  const data={
   ...q,

   question,
   options,
   answerIndex,
   explanation,
   suggestedExplanation:null,
   difficulty,

   id:publishedId,
   verified:true,
   reviewStatus:'published',

   approvedAt:now,
   approvedBy:admin.uid,
   updatedAt:now
  };

  patch[`questionBank/${publishedId}`]=data;

  patch[`pendingQuestions/${id}`]=null;

  patch[`publishedReviewLog/${id}`]={
   queueId:id,
   publishedQuestionId:publishedId,
   publishedAt:now,
   publishedBy:admin.uid,
   sourceDraftId:q.sourceDraftId||null,
   question
  };

  ready++;
 }


 if(!ready){

  alert(
   `No questions are ready for bulk approval.

Incomplete or invalid: ${invalid}

HAI explanations needing individual review: ${flagged}`
  );

  return;
 }


 const message=
  `Publish ${ready} question(s) now?

Skipped — incomplete or invalid: ${invalid}

Skipped — HAI flagged for individual review: ${flagged}

Only the ${ready} valid, unflagged question(s) will be published.`;

 if(!confirm(message))return;

 bulkButton.disabled=true;

 try{

  await update(ref(database),patch);

  alert(
   `${ready} question(s) approved and published.

Skipped — incomplete or invalid: ${invalid}

Skipped — HAI flagged for individual review: ${flagged}`
  );

 }catch(e){

  alert('Bulk approval failed: '+e.message);

  bulkButton.disabled=false;
 }

});


// ADMIN AUTHENTICATION AND QUEUE LISTENER

onAuthStateChanged(auth,user=>{

 admin=user&&user.uid===ADMIN_UID?user:null;

 if(!admin){

  panel.hidden=true;

  if(stop){
   stop();
   stop=null;
  }

  queue={};
  return;
 }

 panel.hidden=false;

 if(stop)stop();

 stop=onValue(
  ref(database,'pendingQuestions'),

  snap=>{
   queue=snap.val()||{};
   render();
  },

  err=>{
   count.textContent='Queue loading error: '+err.message;
  }
 );

});
