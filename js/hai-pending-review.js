
/* Hysteria's Cure — Final Approval Queue
 * Individual approval + bulk approval.
 * Only approved questions are published to questionBank.
 */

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

const busyIds = new Set();
let bulkBusy = false;

const esc = value =>
  String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));

/* --------------------------------------------------
   STYLING
-------------------------------------------------- */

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

#hai-final-review .bulk-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin: 15px 0;
  padding: 12px;
  border: 1px solid var(--qb-line);
  border-radius: 12px;
}

#hai-final-review .bulk-approve {
  padding: 11px 17px;
  border: none;
  border-radius: 9px;
  background: var(--qb-accent, #6d5dfc);
  color: white;
  font-weight: 700;
  cursor: pointer;
}

#hai-final-review .bulk-approve:disabled {
  opacity: .5;
  cursor: not-allowed;
}

#hai-final-review .bulk-status {
  font-size: 12px;
  color: var(--qb-muted);
}

@media(max-width:560px) {
  #hai-final-review .opts {
    grid-template-columns: 1fr;
  }

  #hai-final-review .bulk-approve {
    width: 100%;
  }
}
`;

document.head.append(style);

/* --------------------------------------------------
   PANEL
-------------------------------------------------- */

const panel = document.createElement("section");

panel.id = "hai-final-review";
panel.hidden = true;

panel.innerHTML = `
  <h2>Final Approval Queue</h2>

  <p>
    Questions here are not visible to students.
    Approve only after checking accuracy, options and explanation.
  </p>

  <div class="bulk-toolbar">
    <div>
      <strong>Bulk approval</strong>
      <div class="bulk-status" id="bulk-status">
        Waiting for pending questions.
      </div>
    </div>

    <button
      class="bulk-approve"
      id="approve-all"
      type="button"
      disabled
    >
      Approve All Questions
    </button>
  </div>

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

const approveAllButton = panel.querySelector("#approve-all");
const bulkStatus = panel.querySelector("#bulk-status");

/* --------------------------------------------------
   QUEUE HELPERS
-------------------------------------------------- */

function getPendingEntries() {
  return Object.entries(queue)
    .filter(([_, question]) =>
      question &&
      question.reviewStatus === "pending_review"
    )
    .sort((a, b) =>
      Number(b[1].submittedAt || 0) -
      Number(a[1].submittedAt || 0)
    );
}

/*
 * Read the latest editable values from a question card.
 * This ensures unsaved corrections are included.
 */

function collectCardData(card, original) {
  const options = [...card.querySelectorAll(".opt")]
    .sort((a, b) =>
      Number(a.dataset.i) - Number(b.dataset.i)
    )
    .map(input => input.value.trim());

  return {
    ...original,

    question: card.querySelector(".q").value.trim(),

    options,

    answerIndex: Number(
      card.querySelector(".answer").value
    ),

    explanation: card.querySelector(".explanation").value.trim(),

    difficulty: Number(
      card.querySelector(".difficulty").value
    )
  };
}

/* --------------------------------------------------
   APPROVAL VALIDATION
-------------------------------------------------- */

function validateForApproval(data) {
  const errors = [];

  if (!data.question || !data.question.trim()) {
    errors.push("Question text is missing.");
  }

  if (
    !Array.isArray(data.options) ||
    data.options.length !== 4
  ) {
    errors.push("Exactly four options are required.");
  } else {
    if (data.options.some(option =>
      typeof option !== "string" || !option.trim()
    )) {
      errors.push("One or more options are empty.");
    }

    const normalized = data.options.map(option =>
      String(option).trim().toLowerCase().replace(/\s+/g, " ")
    );

    if (new Set(normalized).size !== 4) {
      errors.push("Duplicate options were detected.");
    }
  }

  if (
    !Number.isInteger(data.answerIndex) ||
    data.answerIndex < 0 ||
    data.answerIndex > 3
  ) {
    errors.push("The correct answer is invalid.");
  }

  if (
    typeof data.explanation !== "string" ||
    !data.explanation.trim()
  ) {
    errors.push("Explanation is missing.");
  }

  if (
    !Number.isInteger(data.difficulty) ||
    data.difficulty < 1 ||
    data.difficulty > 7
  ) {
    errors.push("Difficulty must be between 1 and 7.");
  }

  return errors;
}

/* --------------------------------------------------
   PUBLICATION DATA
-------------------------------------------------- */

function createPublicationData(
  data,
  publishedId,
  now
) {
  return {
    ...data,

    id: publishedId,

    verified: true,
    reviewStatus: "published",

    approvedAt: now,
    approvedBy: admin.uid,
    updatedAt: now
  };
}

/* --------------------------------------------------
   RENDER QUEUE
-------------------------------------------------- */

function render() {
  const entries = getPendingEntries();

  count.textContent =
    `${entries.length} question(s) waiting for final approval.`;

  approveAllButton.disabled =
    !admin ||
    entries.length === 0 ||
    bulkBusy;

  approveAllButton.textContent = bulkBusy
    ? "Publishing..."
    : `Approve All Questions (${entries.length})`;

  if (!entries.length) {
    list.innerHTML = `
      <div class="empty-list">
        The final review queue is empty.
      </div>
    `;

    bulkStatus.textContent = "No pending questions.";
    return;
  }

  bulkStatus.textContent =
    `${entries.length} pending question(s) available for approval.`;

  list.innerHTML = entries.map(([id, q]) => `
    <article class="item" data-id="${esc(id)}">

      <p class="meta">
        ${esc(q.subject || "Subject")}
        · ${esc(q.topic || "Topic")}
        · Difficulty ${esc(q.difficulty || "?")}/7
        · Submitted by ${esc(q.createdBy || "unknown")}
        <br>

        ${
          (q.qualityIssues || []).length
            ? `<strong>Quality warnings:</strong>
               ${esc(q.qualityIssues.join(" · "))}`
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
        ${["A", "B", "C", "D"].map((label, i) => `
          <option
            value="${i}"
            ${Number(q.answerIndex) === i ? "selected" : ""}
          >
            ${label}
          </option>
        `).join("")}
      </select>

      <label>Explanation</label>

      <textarea class="explanation">${esc(q.explanation || "")}</textarea>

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
          Approve & Publish
        </button>

        <button class="btn btn-danger reject" type="button">
          Reject
        </button>

      </div>

    </article>
  `).join("");

  attachCardActions();
}

/* --------------------------------------------------
   SAVE CORRECTIONS
-------------------------------------------------- */

function attachCardActions() {

  list.querySelectorAll(".save").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin || bulkBusy) return;

      const card = button.closest("[data-id]");
      const id = card.dataset.id;

      const original = queue[id];
      if (!original) return;

      const data = collectCardData(card, original);

      const errors = validateForApproval(data);

      if (errors.length) {
        alert(
          "Please correct the following:\n\n" +
          errors.join("\n")
        );
        return;
      }

      button.disabled = true;

      try {

        await update(
          ref(database, `pendingQuestions/${id}`),
          {
            question: data.question,
            options: data.options,
            answerIndex: data.answerIndex,
            explanation: data.explanation,
            difficulty: data.difficulty,
            updatedAt: Date.now(),
            reviewStatus: "pending_review",
            verified: false
          }
        );

        alert(
          "Corrections saved. Question still awaits final approval."
        );

      } catch (error) {

        alert("Save failed: " + error.message);

      } finally {

        button.disabled = false;

      }
    });

  });

  /* ------------------------------------------------
     INDIVIDUAL APPROVAL
  ------------------------------------------------ */

  list.querySelectorAll(".approve").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin || bulkBusy) return;

      const card = button.closest("[data-id]");
      const id = card.dataset.id;

      if (busyIds.has(id)) return;

      const original = queue[id];

      if (!original) return;

      const data = collectCardData(card, original);

      const errors = validateForApproval(data);

      if (errors.length) {
        alert(
          "Cannot approve this question:\n\n" +
          errors.join("\n")
        );
        return;
      }

      if (!confirm(
        "Approve and publish this question?"
      )) return;

      busyIds.add(id);
      button.disabled = true;

      try {

        const publishedId =
          push(ref(database, "questionBank")).key;

        const now = Date.now();

        const publishedData = createPublicationData(
          data,
          publishedId,
          now
        );

        const patch = {
          [`questionBank/${publishedId}`]: publishedData,

          [`pendingQuestions/${id}`]: null,

          [`publishedReviewLog/${id}`]: {
            queueId: id,
            publishedQuestionId: publishedId,
            publishedAt: now,
            publishedBy: admin.uid,
            sourceDraftId: original.sourceDraftId || null,
            question: data.question
          }
        };

        await update(ref(database), patch);

        alert(
          "Approved and published. It is now available in the student question bank."
        );

      } catch (error) {

        alert("Publish failed: " + error.message);

      } finally {

        busyIds.delete(id);
        button.disabled = false;

      }
    });

  });

  /* ------------------------------------------------
     REJECTION
  ------------------------------------------------ */

  list.querySelectorAll(".reject").forEach(button => {

    button.addEventListener("click", async () => {

      if (!admin || bulkBusy) return;

      const id = button.closest("[data-id]").dataset.id;

      const original = queue[id];

      if (!original) return;

      if (!confirm(
        "Reject this question and archive it?"
      )) return;

      button.disabled = true;

      try {

        const now = Date.now();

        await update(ref(database), {
          [`rejectedQuestions/${id}`]: {
            ...original,
            status: "rejected",
            rejectedAt: now,
            rejectedBy: admin.uid
          },

          [`pendingQuestions/${id}`]: null
        });

        alert("Question rejected and archived.");

      } catch (error) {

        alert("Rejection failed: " + error.message);

      } finally {

        button.disabled = false;

      }
    });

  });
}

/* --------------------------------------------------
   APPROVE ALL QUESTIONS
-------------------------------------------------- */

approveAllButton.addEventListener("click", async () => {

  if (!admin || bulkBusy) return;

  const entries = getPendingEntries();

  if (!entries.length) {
    alert("There are no pending questions to approve.");
    return;
  }

  const confirmation = confirm(
    `You are about to approve and publish ALL ${entries.length} questions in the Final Approval Queue.\n\n` +
    "This will:\n" +
    "- Publish them to the student question bank.\n" +
    "- Mark them as verified.\n" +
    "- Remove them from the pending queue.\n" +
    "- Record their approval history.\n\n" +
    "Any corrections currently entered in the question cards will be included.\n\n" +
    "Only continue if you have reviewed these questions and intend to approve every one of them."
  );

  if (!confirmation) return;

  bulkBusy = true;

  approveAllButton.disabled = true;
  approveAllButton.textContent = "Validating questions...";

  const patch = {};
  const now = Date.now();

  const errors = [];

  let approvedCount = 0;

  try {

    /*
     * Validate every question before writing anything.
     * If one question is invalid, the entire batch is cancelled.
     */

    for (const [id, original] of entries) {

      const card = list.querySelector(
        `[data-id="${CSS.escape(id)}"]`
      );

      if (!card) {
        errors.push(
          `${id}: Question card could not be found.`
        );
        continue;
      }

      const data = collectCardData(card, original);

      const validationErrors = validateForApproval(data);

      if (validationErrors.length) {
        errors.push(
          `${id}: ${validationErrors.join(" ")}`
        );
        continue;
      }

      const publishedId =
        push(ref(database, "questionBank")).key;

      if (!publishedId) {
        errors.push(
          `${id}: Could not generate a publication ID.`
        );
        continue;
      }

      const publishedData = createPublicationData(
        data,
        publishedId,
        now
      );

      patch[`questionBank/${publishedId}`] = publishedData;

      patch[`pendingQuestions/${id}`] = null;

      patch[`publishedReviewLog/${id}`] = {
        queueId: id,
        publishedQuestionId: publishedId,
        publishedAt: now,
        publishedBy: admin.uid,
        sourceDraftId: original.sourceDraftId || null,
        question: data.question
      };

      approvedCount++;
    }

    /*
     * No database writes happen if any question fails validation.
     */

    if (errors.length) {

      bulkStatus.textContent =
        `${errors.length} question(s) need correction.`;

      alert(
        "Bulk approval cancelled. Nothing was published.\n\n" +
        errors.join("\n\n")
      );

      return;
    }

    if (!approvedCount) {
      alert("No eligible questions were found.");
      return;
    }

    approveAllButton.textContent = "Publishing questions...";

    /*
     * One multi-location update:
     * publication, pending removal and approval logging
     * happen together as a single database update.
     */

    await update(ref(database), patch);

    bulkStatus.textContent =
      `Successfully published ${approvedCount} question(s).`;

    alert(
      `Bulk approval successful!\n\n` +
      `${approvedCount} question(s) have been approved and published.\n\n` +
      "They are now available in the student question bank."
    );

  } catch (error) {

    bulkStatus.textContent = "Bulk approval failed.";

    alert(
      "Bulk approval failed:\n" + error.message
    );

  } finally {

    bulkBusy = false;

    render();

  }

});

/* --------------------------------------------------
   FIREBASE AUTHENTICATION AND QUEUE LISTENER
-------------------------------------------------- */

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

  if (stop) {
    stop();
  }

  stop = onValue(
    ref(database, "pendingQuestions"),

    snapshot => {

      queue = snapshot.val() || {};

      render();

    },

    error => {

      count.textContent =
        "Queue loading error: " + error.message;

    }
  );

});
