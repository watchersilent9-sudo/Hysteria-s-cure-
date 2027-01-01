/* Final-review queue. Approve publishes; reject archives. */

import { auth, database } from "./firebase-client.js";

import {
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";

import {
  ref,
  onValue,
  push,
  update
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";


const ADMIN_UID = "RtaLjBtKSUgRnWB7ag06CLRCStM2";

let admin = null;
let queue = {};
let stop = null;
let busyIds = new Set();


const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));


const style = document.createElement("style");

style.textContent = `
#hai-final-review {
  margin: 24px 0;
  padding: 18px;
  border: 1px solid var(--qb-line);
  border-radius: var(--qb-radius);
  background: var(--qb-panel);
}

#hai-final-review .item {
  padding: 14px;
  margin: 12px 0;
  border: 1px solid var(--qb-line);
  border-radius: 13px;
}

#hai-final-review textarea,
#hai-final-review input,
#hai-final-review select {
  width: 100%;
  margin: 5px 0 10px;
  padding: 10px;
  background: rgba(5,8,15,.42);
  color: var(--qb-text);
  border: 1px solid var(--qb-line);
  border-radius: 10px;
  font: inherit;
  font-size: 12px;
}

#hai-final-review textarea {
  min-height: 70px;
  resize: vertical;
}

#hai-final-review .opts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

#hai-final-review .actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

#hai-final-review .meta {
  font-size: 11px;
  color: var(--qb-muted);
  line-height: 1.6;
}

@media(max-width:560px) {
  #hai-final-review .opts {
    grid-template-columns: 1fr;
  }
}
`;

document.head.append(style);


// =====================================================
// FINAL APPROVAL QUEUE PANEL
// =====================================================

const panel = document.createElement("section");

panel.id = "hai-final-review";
panel.hidden = true;

panel.innerHTML = `
  <h2>Final Approval Queue</h2>

  <p>
    Questions here are not visible to students.
    Approve only after checking accuracy, options and explanation.
  </p>

  <p id="final-count" class="meta"></p>

  <div id="final-list"></div>
`;


const workspace = document.querySelector(".workspace");

if (workspace) {
  workspace.insertAdjacentElement("beforebegin", panel);
} else {
  document.querySelector(".page")?.append(panel);
}


const list = panel.querySelector("#final-list");
const count = panel.querySelector("#final-count");


// =====================================================
// RENDER QUEUE
// =====================================================

function render() {

  const entries = Object.entries(queue)
    .filter(([_, q]) =>
      q && q.reviewStatus === "pending_review"
    )
    .sort((a, b) =>
      Number(b[1].submittedAt || 0) -
      Number(a[1].submittedAt || 0)
    );


  count.textContent =
    `${entries.length} question(s) waiting for final approval.`;


  if (!entries.length) {
    list.innerHTML =
      '<div class="empty-list">The final review queue is empty.</div>';

    return;
  }


  list.innerHTML = entries.map(([id, q]) => `

    <article class="item" data-id="${esc(id)}">

      <p class="meta">

        ${esc(q.subject || "Subject")}
        ·
        ${esc(q.topic || "Topic")}
        ·
        Difficulty ${esc(q.difficulty || "?")}/7
        ·
        Submitted by ${esc(q.createdBy || "unknown")}

        <br>

        ${
          (q.qualityIssues || []).length
            ? `
              <strong>Quality warnings:</strong>
              ${esc(q.qualityIssues.join(" · "))}
            `
            : "No automatic quality warnings."
        }

      </p>


      <label>Question</label>

      <textarea class="q">${esc(q.question || "")}</textarea>


      <label>Options</label>

      <div class="opts">

        ${[0, 1, 2, 3].map(i => `
          <textarea
            class="opt"
            data-i="${i}"
          >${esc(q.options?.[i] || "")}</textarea>
        `).join("")}

      </div>


      <label>Correct answer</label>

      <select class="answer">

        ${["A", "B", "C", "D"].map((l, i) => `
          <option
            value="${i}"
            ${Number(q.answerIndex) === i ? "selected" : ""}
          >
            ${l}
          </option>
        `).join("")}

      </select>


      <p class="meta">

        <strong>HAI explanation status:</strong>

        ${esc(q.explanationStatus || "not recorded")}

        ·

        ${
          q.explanationProvider
            ? `
              Provider: ${esc(q.explanationProvider)}
              ·
              Model: ${esc(q.explanationModel || "unknown")}
              ·
              Confidence: ${esc(q.explanationConfidence || "unknown")}
            `
            : "No HAI metadata"
        }

        ${
          q.explanationStatus === "needs_review"
            ? `
              <br>
              <strong>Attention:</strong>
              HAI flagged this explanation for manual review.
              Check it before publishing.
            `
            : ""
        }

      </p>


      <label>Explanation</label>

      <textarea class="explanation">${esc(
        q.suggestedExplanation || q.explanation || ""
      )}</textarea>


      <label>Difficulty</label>

      <input
        class="difficulty"
        type="number"
        min="1"
        max="7"
        value="${esc(q.difficulty || 1)}"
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

  `).join("");


  // ===================================================
  // SAVE CORRECTIONS
  // Does NOT publish the question.
  // ===================================================

  list.querySelectorAll(".save").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin) return;

      const card = button.closest("[data-id]");
      const id = card.dataset.id;

      const opts = [
        ...card.querySelectorAll(".opt")
      ]
        .sort((a, b) =>
          Number(a.dataset.i) - Number(b.dataset.i)
        )
        .map(x => x.value.trim());


      const previousStatus = queue[id].explanationStatus;


      const data = {

        question:
          card.querySelector(".q").value.trim(),

        options: opts,

        answerIndex:
          Number(card.querySelector(".answer").value),

        explanation:
          card.querySelector(".explanation").value.trim(),

        suggestedExplanation: null,

        explanationStatus:
          previousStatus === "needs_review"
            ? "reviewed"
            : previousStatus,

        explanationReviewedAt:
          previousStatus === "needs_review"
            ? Date.now()
            : (queue[id].explanationReviewedAt || null),

        explanationReviewedBy:
          previousStatus === "needs_review"
            ? admin.uid
            : (queue[id].explanationReviewedBy || null),

        difficulty:
          Number(card.querySelector(".difficulty").value),

        updatedAt: Date.now(),

        // Saving corrections does not publish.
        reviewStatus: "pending_review",
        verified: false
      };


      if (
        !data.question ||
        opts.length !== 4 ||
        opts.some(x => !x) ||
        !data.explanation ||
        data.difficulty < 1 ||
        data.difficulty > 7
      ) {

        alert(
          "Complete all fields and options before saving."
        );

        return;
      }


      button.disabled = true;

      try {

        await update(
          ref(database, `pendingQuestions/${id}`),
          data
        );

        alert(
          "Corrections saved. Question still awaits final approval."
        );

      } catch (e) {

        alert("Save failed: " + e.message);

      } finally {

        button.disabled = false;

      }

    });

  });


  // ===================================================
  // APPROVE AND PUBLISH
  // ===================================================

  list.querySelectorAll(".approve").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin) return;

      const card = button.closest("[data-id]");
      const id = card.dataset.id;

      if (busyIds.has(id)) return;

      const q = queue[id];

      if (!q) return;

      busyIds.add(id);
      button.disabled = true;


      try {

        const options = [
          ...card.querySelectorAll(".opt")
        ]
          .sort((a, b) =>
            Number(a.dataset.i) - Number(b.dataset.i)
          )
          .map(x => x.value.trim());


        const publishedId =
          push(ref(database, "questionBank")).key;

        const now = Date.now();


        const data = {

          ...q,

          question:
            card.querySelector(".q").value.trim(),

          options,

          answerIndex:
            Number(card.querySelector(".answer").value),

          explanation:
            card.querySelector(".explanation").value.trim(),

          suggestedExplanation: null,

          explanationStatus:
            q.explanationStatus === "needs_review"
              ? "reviewed"
              : q.explanationStatus,

          explanationReviewedAt:
            q.explanationStatus === "needs_review"
              ? now
              : (q.explanationReviewedAt || null),

          explanationReviewedBy:
            q.explanationStatus === "needs_review"
              ? admin.uid
              : (q.explanationReviewedBy || null),

          difficulty:
            Number(card.querySelector(".difficulty").value),

          id: publishedId,

          verified: true,
          reviewStatus: "published",

          approvedAt: now,
          approvedBy: admin.uid,
          updatedAt: now

        };


        if (
          !data.question ||
          options.length !== 4 ||
          options.some(x => !x) ||
          !data.explanation ||
          data.difficulty < 1 ||
          data.difficulty > 7
        ) {

          throw new Error(
            "Please correct incomplete fields first."
          );

        }


        const patch = {

          [`questionBank/${publishedId}`]: data,

          [`pendingQuestions/${id}`]: null,

          [`publishedReviewLog/${id}`]: {

            queueId: id,

            publishedQuestionId: publishedId,

            publishedAt: now,

            publishedBy: admin.uid,

            sourceDraftId:
              q.sourceDraftId || null,

            question: data.question

          }

        };


        await update(ref(database), patch);


        alert(
          "Approved and published. It is now available in the student question bank."
        );


      } catch (e) {

        alert("Publish failed: " + e.message);

      } finally {

        busyIds.delete(id);
        button.disabled = false;

      }

    });

  });


  // ===================================================
  // REJECT AND ARCHIVE
  // ===================================================

  list.querySelectorAll(".reject").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin) return;

      const id =
        button.closest("[data-id]").dataset.id;


      if (!confirm(
        "Reject this question and archive it?"
      )) return;


      try {

        const now = Date.now();

        await update(ref(database), {

          [`rejectedQuestions/${id}`]: {

            ...queue[id],

            status: "rejected",

            rejectedAt: now,

            rejectedBy: admin.uid

          },

          [`pendingQuestions/${id}`]: null

        });


        alert("Question rejected and archived.");


      } catch (e) {

        alert("Reject failed: " + e.message);

      }

    });

  });

}


// =====================================================
// ADMIN AUTHENTICATION AND LIVE QUEUE
// =====================================================

onAuthStateChanged(auth, user => {

  admin =
    user && user.uid === ADMIN_UID
      ? user
      : null;


  if (!admin) {

    panel.hidden = true;

    if (stop) {
      stop();
      stop = null;
    }

    queue = {};

    return;

  }


  panel.hidden = false;


  if (stop) stop();


  stop = onValue(
    ref(database, "pendingQuestions"),

    snap => {

      queue = snap.val() || {};

      render();

    },

    err => {

      count.textContent =
        "Queue loading error: " + err.message;

    }

  );

});
