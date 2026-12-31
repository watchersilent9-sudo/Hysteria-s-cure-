
/*
 * Hysteria's Cure — Practice Question Engine
 * Algorithm Collapse v0.4 — Shared Global Rotation
 *
 * Preserves:
 * - Seven-star difficulty selection
 * - Scoring, XP and progression
 * - Answer streaks and daily practice streaks
 * - Subject/topic performance statistics
 * - Mistake tracking
 * - Firebase progress saving
 * - Gamer Quick Duel compatibility
 *
 * Rotation:
 * - Each question has its own 24-permutation history.
 * - Firebase transactions reserve arrangements globally.
 * - A new randomized cycle starts after all 24 are used.
 * - Arrangements are reserved immediately before display.
 * - Quick Duel uses the same preparation callback.
 */

import { selectPracticeSetAsync } from "./question-selector.js";
import { validateQuestionCatalogue } from "./question-catalogue.js";

import {
  createCollapseVariant,
  validateCollapseVariant
} from "./algorithm-collapse.js";

import { auth, database } from "./firebase-client.js";

import {
  ref,
  get,
  set,
  runTransaction
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";

const SUPABASE_FUNCTION_URL =
  "https://iltnklpuyifvnojiqrkh.supabase.co/functions/v1/manage-question-assets";

const SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_wMSMx1WpGWn7Tk0zBUDAhg_Jlj8RWDO";

const ROTATION_PATH = "algorithmCollapseRotation";
const ROTATION_VERSION = 1;
const PERMUTATIONS_PER_CYCLE = 24;

/* -------------------------------------------------------
   QUESTION IMAGE ACCESS
------------------------------------------------------- */

async function getPublishedQuestionImage(questionId) {
  if (!questionId || !auth.currentUser) return null;

  try {
    const token = await auth.currentUser.getIdToken();

    const form = new FormData();
    form.append("action", "sign-published");
    form.append("questionId", String(questionId));

    const response = await fetch(SUPABASE_FUNCTION_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_PUBLISHABLE_KEY
      },
      body: form
    });

    if (!response.ok) {
      throw new Error(
        `Image request failed with status ${response.status}.`
      );
    }

    const result = await response.json();

    return result.success && result.signedUrl
      ? result.signedUrl
      : null;

  } catch (error) {
    console.warn("Question image unavailable:", error);
    return null;
  }
}

/* -------------------------------------------------------
   DOM REFERENCES
------------------------------------------------------- */

const $ = id => document.getElementById(id);

const subjectSearch = $("subject-search");
const topicSearch = $("topic-search");
const starSelector = $("star-selector");
const starDescription = $("star-description");
const materialsInput = $("materials");
const fileList = $("file-list");
const questionCountSelect = $("question-count");
const practiceStrategy = $("practice-strategy");
const findButton = $("find-questions");
const engineMessage = $("engine-message");
const catalogueStatus = $("catalogue-status");

const mainContainer = document.querySelector("main.engine");
const practiceSetup = $("practice-setup");

/* -------------------------------------------------------
   REWARDS AND PROGRESSION
------------------------------------------------------- */

const rewardPoints = {
  1: 2,
  2: 5,
  3: 10,
  4: 15,
  5: 20,
  6: 20,
  7: 20
};

const progressionThresholds = {
  basic: 0,
  intermediate: 500,
  mastery: 7500,
  genius: 30000,
  hell: 70000,
  hellMastery: 100000
};

const difficultyDescriptions = {
  1: "Foundation recall",
  2: "Understanding",
  3: "Application",
  4: "Analysis",
  5: "Multi-concept",
  6: "Advanced reasoning",
  7: "Mastery"
};

const validFactions = [
  "readers",
  "gamers",
  "movie-lovers",
  "independent"
];

const factionExperience = {
  readers: {
    name: "Readers",
    introduction:
      "Look beyond the answer. Examine the reasoning and discover what the concept reveals.",
    correct:
      "Correct. Now consider the principle behind your answer.",
    incorrect:
      "Not quite. Re-examine the explanation and identify the concept you missed."
  },

  gamers: {
    name: "Gamers",
    introduction:
      "Choose normal practice or challenge a simulated bot in a timed duel.",
    correct:
      "Correct. Points added to your score.",
    incorrect:
      "Incorrect. Review the answer and learn from the mistake."
  },

  "movie-lovers": {
    name: "Movie Lovers",
    introduction:
      "Examine the clues, connect the details, and work out why the answer makes sense.",
    correct:
      "Correct. You found the right answer.",
    incorrect:
      "That wasn't the right answer. Re-examine the clues and explanation."
  },

  independent: {
    name: "Independent",
    introduction:
      "Your practice, your approach. Build your understanding one question at a time.",
    correct:
      "Correct. Keep building your understanding.",
    incorrect:
      "Not quite. Review the explanation and apply the concept again."
  }
};

/* -------------------------------------------------------
   SESSION STATE
------------------------------------------------------- */

let selectedDifficulty = 1;
let currentFaction = "independent";

let currentQuestions = [];
let currentQuestionIndex = 0;

let sessionPointsEarned = 0;
let sessionPointPenalties = 0;
let sessionXP = 0;

let questionsAnswered = 0;
let correctAnswers = 0;

let currentAnswerStreak = 0;
let bestAnswerStreak = 0;
let dailyPracticeStreak = 0;

let incorrectQuestions = [];

let sessionSubjectStats = new Map();
let sessionTopicStats = new Map();

let loadingQuestions = false;
let answeringQuestion = false;
let sessionFinished = false;
let savingSession = false;

let questionArea = null;
let resultsArea = null;

let preparedQuestions = new Map();
let preparingQuestionIndex = null;
let renderRequestToken = 0;

/* -------------------------------------------------------
   PERMUTATION GENERATION
------------------------------------------------------- */

function generatePermutations(values) {
  if (values.length <= 1) return [values];

  const result = [];

  for (let i = 0; i < values.length; i++) {
    const remaining = values.filter((_, index) => index !== i);

    for (const tail of generatePermutations(remaining)) {
      result.push([values[i], ...tail]);
    }
  }

  return result;
}

const ALL_PERMUTATIONS = generatePermutations([0, 1, 2, 3]);

/*
 * Validates the 24-entry permutation history.
 * Each entry is an integer from 0 to 23.
 */
function isValidRotationOrder(order) {
  return (
    Array.isArray(order) &&
    order.length === PERMUTATIONS_PER_CYCLE &&
    order.every(
      value =>
        Number.isInteger(value) &&
        value >= 0 &&
        value < PERMUTATIONS_PER_CYCLE
    ) &&
    new Set(order).size === PERMUTATIONS_PER_CYCLE
  );
}

/*
 * Validates one four-option arrangement.
 * Each entry is an integer from 0 to 3.
 */
function isValidOptionOrder(order) {
  return (
    Array.isArray(order) &&
    order.length === 4 &&
    order.every(
      value =>
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 3
    ) &&
    new Set(order).size === 4
  );
}

function secureRandomInt(max) {
  if (!Number.isInteger(max) || max < 1) {
    throw new Error("Invalid rotation random range.");
  }

  if (
    !globalThis.crypto ||
    typeof globalThis.crypto.getRandomValues !== "function"
  ) {
    throw new Error("Secure rotation randomisation is unavailable.");
  }

  const range = 0x100000000;
  const limit = range - (range % max);
  const values = new Uint32Array(1);

  do {
    globalThis.crypto.getRandomValues(values);
  } while (values[0] >= limit);

  return values[0] % max;
}

function createRandomPermutationOrder() {
  const order = Array.from(
    { length: PERMUTATIONS_PER_CYCLE },
    (_, index) => index
  );

  for (let i = order.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }

  return order;
}

/* -------------------------------------------------------
   FIREBASE ROTATION KEYS AND STATE
------------------------------------------------------- */

/*
 * Hex encoding avoids Firebase-forbidden characters and
 * prevents collisions caused by replacing characters.
 */
function encodeQuestionRotationKey(questionId) {
  const source = String(questionId ?? "").trim();

  if (!source) {
    throw new Error("A question ID is required for global rotation.");
  }

  const bytes = new TextEncoder().encode(source);

  if (bytes.length > 350) {
    throw new Error(
      "This question ID is too long for a rotation record."
    );
  }

  return "q_" + Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function isValidRotationState(state) {
  return (
    state &&
    typeof state === "object" &&
    state.version === ROTATION_VERSION &&
    Number.isInteger(state.cycle) &&
    state.cycle >= 1 &&
    Number.isInteger(state.nextIndex) &&
    state.nextIndex >= 0 &&
    state.nextIndex <= PERMUTATIONS_PER_CYCLE &&
    isValidRotationOrder(state.order)
  );
}

/* -------------------------------------------------------
   GLOBAL ROTATION RESERVATION
------------------------------------------------------- */

/*
 * Reserves one globally unique arrangement for a question.
 *
 * IMPORTANT:
 * The allocation is read from transactionResult.snapshot.
 * This is the snapshot produced by this transaction, not
 * a later independent database read of lastAllocation.
 *
 * The transaction callback may run more than once.
 * Therefore, random values are generated outside it.
 */
async function reserveQuestionPermutation(questionId) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error(
      "Sign in to use shared Algorithm Collapse rotation. " +
      "A guest session cannot reserve a global arrangement."
    );
  }

  const key = encodeQuestionRotationKey(questionId);

  const rotationRef = ref(
    database,
    `${ROTATION_PATH}/${key}`
  );

  const nextCycleOrder = createRandomPermutationOrder();

  const transactionResult = await runTransaction(
    rotationRef,
    currentData => {
      let cycle;
      let order;
      let nextIndex;

      if (!currentData) {
        cycle = 1;
        order = nextCycleOrder;
        nextIndex = 0;

      } else if (!isValidRotationState(currentData)) {
        /*
         * Invalid or outdated state:
         * start a new cycle rather than trusting corrupt data.
         */
        cycle = Math.max(
          1,
          Number(currentData.cycle) || 0
        ) + 1;

        order = nextCycleOrder;
        nextIndex = 0;

      } else if (
        currentData.nextIndex >= PERMUTATIONS_PER_CYCLE
      ) {
        cycle = currentData.cycle + 1;
        order = nextCycleOrder;
        nextIndex = 0;

      } else {
        cycle = currentData.cycle;
        order = currentData.order;
        nextIndex = currentData.nextIndex;
      }

      const allocationIndex = nextIndex;
      const permutationIndex = order[allocationIndex];

      const sequence =
        (cycle - 1) * PERMUTATIONS_PER_CYCLE +
        allocationIndex + 1;

      const optionOrder = ALL_PERMUTATIONS[permutationIndex];

      return {
        version: ROTATION_VERSION,
        cycle,
        nextIndex: allocationIndex + 1,
        order,

        totalAllocated: sequence,

        lastAllocation: {
          cycle,
          index: allocationIndex,
          sequence,
          permutationIndex,
          optionOrder,
          allocatedAt: Date.now()
        }
      };
    },
    { applyLocally: false }
  );

  if (!transactionResult.committed) {
    throw new Error(
      "Firebase did not commit the global rotation reservation."
    );
  }

  /*
   * Use this transaction's committed snapshot.
   * Do not perform a separate get() for lastAllocation:
   * another user's transaction could overwrite that field.
   */
  const state = transactionResult.snapshot.val();
  const allocation = state?.lastAllocation;

  if (
    !allocation ||
    !isValidOptionOrder(allocation.optionOrder) ||
    !Number.isInteger(allocation.sequence) ||
    allocation.sequence < 1 ||
    !Number.isInteger(allocation.cycle) ||
    allocation.cycle < 1 ||
    !Number.isInteger(allocation.index) ||
    allocation.index < 0 ||
    allocation.index >= PERMUTATIONS_PER_CYCLE ||
    !Number.isInteger(allocation.permutationIndex) ||
    allocation.permutationIndex < 0 ||
    allocation.permutationIndex >= PERMUTATIONS_PER_CYCLE
  ) {
    throw new Error(
      "Firebase returned an invalid rotation allocation."
    );
  }

  /*
   * Confirm the stored option arrangement matches the
   * permutation index recorded by the transaction.
   */
  const expectedOrder =
    ALL_PERMUTATIONS[allocation.permutationIndex];

  if (
    !expectedOrder ||
    expectedOrder.some(
      (value, index) => value !== allocation.optionOrder[index]
    )
  ) {
    throw new Error(
      "The reserved option arrangement failed integrity validation."
    );
  }

  return {
    cycle: allocation.cycle,
    index: allocation.index,
    sequence: allocation.sequence,
    permutationIndex: allocation.permutationIndex,
    optionOrder: [...allocation.optionOrder]
  };
}

/* -------------------------------------------------------
   QUESTION PREPARATION
------------------------------------------------------- */

async function prepareQuestionForPresentation(original) {
  if (!original || typeof original !== "object") {
    throw new Error("Cannot prepare an invalid question.");
  }

  const originalId = String(original.id ?? "").trim();

  if (!originalId) {
    throw new Error(
      "A question without an original ID cannot use global rotation."
    );
  }

  if (
    !Array.isArray(original.options) ||
    original.options.length !== 4
  ) {
    throw new Error(
      `Question ${originalId} does not contain exactly four options.`
    );
  }

  const allocation = await reserveQuestionPermutation(originalId);

  if (!isValidOptionOrder(allocation.optionOrder)) {
    throw new Error(
      "The reserved option arrangement is invalid."
    );
  }

  const variant = createCollapseVariant(
    originalId,
    original,
    allocation.sequence,
    {
      optionOrder: allocation.optionOrder
    }
  );

  const validation = validateCollapseVariant(
    variant,
    original
  );

  if (!validation.valid) {
    throw new Error(
      "Algorithm Collapse validation failed: " +
      validation.errors.join(" ")
    );
  }

  return {
    ...original,

    id: originalId,
    originalQuestionId: originalId,

    question: variant.question,
    options: [...variant.options],
    answerIndex: variant.answerIndex,
    explanation: variant.explanation,

    algorithmCollapse: {
      enabled: true,
      variantId: variant.id,
      sequence: variant.sequence,
      cycle: allocation.cycle,
      permutationIndex: allocation.permutationIndex,
      optionOrder: [...allocation.optionOrder],
      transformation: [...variant.transformation],
      sourceOptionOrder: [...variant.sourceOptionOrder],

      validation: {
        valid: validation.valid,
        answerContentPreserved:
          validation.checks.answerContentPreserved,
        optionsConsistent:
          validation.checks.optionsConsistent
      }
    }
  };
}

/* -------------------------------------------------------
   PROGRESSION
------------------------------------------------------- */

function calculateProgression(
  totalXP,
  officialLevel = "Basic",
  officialStage = "Standard"
) {
  const xp = Math.max(0, Number(totalXP) || 0);
  const level = String(officialLevel || "Basic");
  const stage = String(officialStage || "Standard");

  let currentThreshold = progressionThresholds.basic;
  let nextThreshold = progressionThresholds.intermediate;
  let nextName = "Intermediate";

  if (level === "Hell-Mastery") {
    currentThreshold = progressionThresholds.hellMastery;
    nextThreshold = null;
    nextName = null;

  } else if (level === "Genius" && stage === "Hell") {
    currentThreshold = progressionThresholds.hell;
    nextThreshold = progressionThresholds.hellMastery;
    nextName = "Hell-Mastery";

  } else if (level === "Genius") {
    currentThreshold = progressionThresholds.genius;
    nextThreshold = progressionThresholds.hell;
    nextName = "Genius — Hell Stage";

  } else if (level === "Mastery") {
    currentThreshold = progressionThresholds.mastery;
    nextThreshold = progressionThresholds.genius;
    nextName = "Genius";

  } else if (level === "Intermediate") {
    currentThreshold = progressionThresholds.intermediate;
    nextThreshold = progressionThresholds.mastery;
    nextName = "Mastery";
  }

  const eligible =
    nextThreshold !== null && xp >= nextThreshold;

  const xpToNextLevel = nextThreshold === null
    ? 0
    : Math.max(0, nextThreshold - xp);

  const range = nextThreshold === null
    ? 0
    : nextThreshold - currentThreshold;

  const levelProgress = nextThreshold === null
    ? 100
    : Math.min(
        100,
        Math.floor(
          (Math.max(0, xp - currentThreshold) / range) * 100
        )
      );

  return {
    level,
    stage,
    nextLevelXP: nextThreshold,
    nextLevelName: nextName,
    xpToNextLevel,
    levelProgress,
    eligible
  };
}

function getSessionPointsChange() {
  return sessionPointsEarned - sessionPointPenalties;
}

/* -------------------------------------------------------
   GENERAL UTILITIES
------------------------------------------------------- */

function createElement(tag, className = "", text = "") {
  const element = document.createElement(tag);

  if (className) element.className = className;
  if (text !== "") element.textContent = text;

  return element;
}

function showMessage(message) {
  if (engineMessage) {
    engineMessage.textContent = message;
  }
}

function setButtonBusy(busy) {
  if (!findButton) return;

  findButton.disabled = busy;
  findButton.textContent = busy
    ? "Preparing questions..."
    : "Find Questions";
}

function withTimeout(promise, ms, message) {
  let timeoutId;

  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error(message)),
        ms
      );
    })
  ]).finally(() => clearTimeout(timeoutId));
}

function updateCatalogueStatus() {
  if (!catalogueStatus) return;

  try {
    const result = validateQuestionCatalogue();

    catalogueStatus.textContent = result.valid
      ? `Local catalogue ready: ${result.totalQuestions} questions, ${result.uniqueIds} unique IDs.`
      : `Local catalogue has ${result.errors.length} issue(s): ${result.errors.slice(0, 3).join(" ")}`;

  } catch (error) {
    console.error("Catalogue validation failed:", error);

    catalogueStatus.textContent =
      "Local catalogue status could not be checked.";
  }
}

/* -------------------------------------------------------
   STREAK SYSTEM
------------------------------------------------------- */

function updateStreakDisplay() {
  const current = $("streak-current");
  const best = $("streak-best");
  const daily = $("streak-daily");

  if (current) current.textContent = String(currentAnswerStreak);
  if (best) best.textContent = String(bestAnswerStreak);
  if (daily) daily.textContent = String(dailyPracticeStreak);
}

function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function getYesterdayDateKey() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  return getLocalDateKey(yesterday);
}

async function loadStreakProfile() {
  const user = auth.currentUser;

  if (!user) {
    bestAnswerStreak = 0;
    dailyPracticeStreak = 0;
    updateStreakDisplay();
    return;
  }

  try {
    const snapshot = await get(
      ref(database, `users/${user.uid}/progress`)
    );

    const data = snapshot.val() || {};

    bestAnswerStreak = Math.max(
      0,
      Number(data.bestAnswerStreak) || 0
    );

    dailyPracticeStreak = Math.max(
      0,
      Number(data.dailyPracticeStreak) || 0
    );

    updateStreakDisplay();

  } catch (error) {
    console.warn("Could not load streak profile:", error);
  }
}

/* -------------------------------------------------------
   DIFFICULTY SELECTION
------------------------------------------------------- */

function selectDifficulty(level) {
  const difficulty = Number(level);

  if (
    !Number.isInteger(difficulty) ||
    difficulty < 1 ||
    difficulty > 7
  ) {
    return;
  }

  selectedDifficulty = difficulty;

  starSelector?.querySelectorAll("[data-level]").forEach(button => {
    const selected =
      Number(button.dataset.level) === difficulty;

    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });

  if (starDescription) {
    starDescription.textContent =
      `${difficulty} star${difficulty === 1 ? "" : "s"} — ${difficultyDescriptions[difficulty]}`;
  }
}

starSelector?.addEventListener("click", event => {
  const button = event.target.closest("[data-level]");

  if (button && starSelector.contains(button)) {
    selectDifficulty(button.dataset.level);
  }
});

selectDifficulty(selectedDifficulty);

/* -------------------------------------------------------
   MATERIALS DISPLAY
------------------------------------------------------- */

materialsInput?.addEventListener("change", () => {
  if (!fileList) return;

  fileList.replaceChildren();

  const files = Array.from(materialsInput.files || []);

  if (!files.length) {
    fileList.textContent = "No files selected.";
    return;
  }

  for (const file of files) {
    fileList.appendChild(
      createElement(
        "p",
        "",
        `${file.name} — ${(file.size / 1024).toFixed(1)} KB`
      )
    );
  }

  showMessage(
    "Files are listed only. Uploading and extracting document contents are not implemented yet."
  );
});

/* -------------------------------------------------------
   QUESTION INTERFACE
------------------------------------------------------- */

function createQuestionInterface() {
  if (!mainContainer) return;

  questionArea = $("question-area");
  resultsArea = $("question-results");

  if (!questionArea) {
    questionArea = createElement("section", "panel");
    questionArea.id = "question-area";
    questionArea.setAttribute("aria-live", "polite");

    const controlsPanel = findButton?.closest(".panel");

    if (controlsPanel) {
      controlsPanel.insertAdjacentElement(
        "afterend",
        questionArea
      );
    } else {
      mainContainer.appendChild(questionArea);
    }
  }

  if (!resultsArea) {
    resultsArea = createElement("section", "panel");
    resultsArea.id = "question-results";
    resultsArea.setAttribute("aria-live", "polite");

    questionArea.insertAdjacentElement(
      "afterend",
      resultsArea
    );
  }

  questionArea.hidden = true;
  resultsArea.hidden = true;
}

function enterPracticeWorkspace() {
  mainContainer?.classList.add("session-active");

  if (practiceSetup) {
    practiceSetup.setAttribute("aria-hidden", "true");
  }
}

function leavePracticeWorkspace() {
  mainContainer?.classList.remove("session-active");

  if (practiceSetup) {
    practiceSetup.removeAttribute("aria-hidden");
  }
}

/* -------------------------------------------------------
   SESSION RESET
------------------------------------------------------- */

function resetSession() {
  leavePracticeWorkspace();

  renderRequestToken++;
  preparingQuestionIndex = null;
  preparedQuestions.clear();

  currentQuestions = [];
  currentQuestionIndex = 0;

  sessionPointsEarned = 0;
  sessionPointPenalties = 0;
  sessionXP = 0;

  questionsAnswered = 0;
  correctAnswers = 0;

  currentAnswerStreak = 0;
  incorrectQuestions = [];

  sessionSubjectStats = new Map();
  sessionTopicStats = new Map();

  answeringQuestion = false;
  sessionFinished = false;
  savingSession = false;

  updateStreakDisplay();

  if (questionArea) {
    questionArea.replaceChildren();
    questionArea.hidden = true;
    questionArea.classList.remove("question-card-live");
  }

  if (resultsArea) {
    resultsArea.replaceChildren();
    resultsArea.hidden = true;
  }
}

/* -------------------------------------------------------
   FACTION LOADING
------------------------------------------------------- */

async function loadUserFaction() {
  const user = auth.currentUser;

  if (!user) {
    currentFaction = "independent";
    return currentFaction;
  }

  try {
    const snapshot = await withTimeout(
      get(ref(database, `users/${user.uid}/faction`)),
      2500,
      "Faction lookup timed out."
    );

    const faction = snapshot.val();

    currentFaction = validFactions.includes(faction)
      ? faction
      : "independent";

  } catch (error) {
    console.warn(
      "Using Independent experience because faction lookup failed:",
      error
    );

    currentFaction = "independent";
  }

  return currentFaction;
}

/* -------------------------------------------------------
   QUESTION VALIDATION
------------------------------------------------------- */

function isUsableQuestion(question) {
  if (!question || typeof question !== "object") return false;

  if (
    typeof question.question !== "string" ||
    !question.question.trim()
  ) {
    return false;
  }

  if (
    !Array.isArray(question.options) ||
    question.options.length !== 4
  ) {
    return false;
  }

  if (
    !Number.isInteger(question.answerIndex) ||
    question.answerIndex < 0 ||
    question.answerIndex >= question.options.length
  ) {
    return false;
  }

  const difficulty = Number(question.difficulty);

  return (
    Number.isInteger(difficulty) &&
    difficulty >= 1 &&
    difficulty <= 7 &&
    question.options.every(option =>
      typeof option === "string" && option.trim()
    ) &&
    Boolean(String(question.id ?? "").trim())
  );
}

/* -------------------------------------------------------
   QUESTION LOADING
------------------------------------------------------- */

async function loadQuestions() {
  if (loadingQuestions) return;

  loadingQuestions = true;
  setButtonBusy(true);

  try {
    createQuestionInterface();
    resetSession();

    const subject = subjectSearch?.value.trim() || "";
    const topic = topicSearch?.value.trim() || "";

    const count = Math.min(
      50,
      Math.max(
        1,
        Number.parseInt(questionCountSelect?.value || "10", 10) || 10
      )
    );

    const strategy = practiceStrategy?.value || "random";

    if (!["random", "progressive", "challenge"].includes(strategy)) {
      throw new Error("Please select a valid question order.");
    }

    const factionPromise = loadUserFaction();

    const filters = {
      subject,
      topic,
      minDifficulty: selectedDifficulty,
      maxDifficulty: selectedDifficulty,
      count,
      strategy
    };

    showMessage(
      "Finding questions in the local catalogue and shared question bank..."
    );

    const selectedQuestions = await withTimeout(
      selectPracticeSetAsync(filters),
      9000,
      "Question loading took too long. Please try again."
    );

    const usableQuestions = Array.isArray(selectedQuestions)
      ? selectedQuestions.filter(isUsableQuestion)
      : [];

    await Promise.race([
      factionPromise,
      new Promise(resolve => setTimeout(resolve, 2500))
    ]);

    await loadStreakProfile();

    window.dispatchEvent(
      new CustomEvent("hc:faction-loaded", {
        detail: { faction: currentFaction }
      })
    );

    if (!usableQuestions.length) {
      showMessage(
        "No usable questions matched your subject, topic and star level. " +
        "The shared rotation system requires four options and a valid question ID."
      );

      return;
    }

    currentQuestions = usableQuestions;
    preparedQuestions.clear();

    const gameMode = $("game-mode")?.value || "practice";

    if (
      currentFaction === "gamers" &&
      gameMode !== "practice"
    ) {
      if (gameMode !== "quick-duel") {
        showMessage(
          `${gameMode === "survival" ? "Survival" : "Ranked Challenge"} is not implemented yet. Choose Quick Duel or Normal Practice.`
        );

        return;
      }

      window.dispatchEvent(
        new CustomEvent("hc:questions-loaded", {
          detail: {
            questions: currentQuestions,
            faction: currentFaction,
            mode: gameMode,
            prepareQuestion: prepareQuestionForPresentation
          }
        })
      );

      showMessage(
        `Quick Duel started. ${currentQuestions.length} original questions are ready for individual rotation reservations.`
      );

      return;
    }

    if (questionArea) {
      questionArea.hidden = false;
    }

    if (resultsArea) {
      resultsArea.hidden = true;
      resultsArea.replaceChildren();
    }

    enterPracticeWorkspace();

    const experience =
      factionExperience[currentFaction] ||
      factionExperience.independent;

    showMessage(
      `${experience.name}: ${currentQuestions.length} questions found at ${selectedDifficulty}★. Each arrangement will be reserved before its question is displayed.`
    );

    renderCurrentQuestion();

    questionArea?.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });

  } catch (error) {
    console.error("Question engine error:", error);

    currentQuestions = [];
    preparedQuestions.clear();
    leavePracticeWorkspace();

    if (questionArea) {
      questionArea.replaceChildren();
      questionArea.hidden = true;
    }

    if (resultsArea) {
      resultsArea.hidden = true;
    }

    showMessage(
      error.message ||
      "Something went wrong while loading questions."
    );

  } finally {
    loadingQuestions = false;
    setButtonBusy(false);
  }
}

/* -------------------------------------------------------
   QUESTION RENDERING
------------------------------------------------------- */

async function renderCurrentQuestion() {
  if (!questionArea || sessionFinished) return;

  if (currentQuestionIndex >= currentQuestions.length) {
    finishSession();
    return;
  }

  if (preparingQuestionIndex === currentQuestionIndex) {
    return;
  }

  const index = currentQuestionIndex;
  const requestToken = ++renderRequestToken;

  preparingQuestionIndex = index;
  answeringQuestion = false;

  questionArea.replaceChildren();
  questionArea.hidden = false;
  questionArea.classList.add("question-card-live");

  questionArea.appendChild(
    createElement("p", "question-eyebrow", "PREPARING YOUR NEXT CHALLENGE")
  );

  questionArea.appendChild(
    createElement(
      "p",
      "hint",
      "Reserving a globally unused answer arrangement..."
    )
  );

  try {
    let question = preparedQuestions.get(index);

    if (!question) {
      question = await prepareQuestionForPresentation(
        currentQuestions[index]
      );

      preparedQuestions.set(index, question);
    }

    if (
      requestToken !== renderRequestToken ||
      index !== currentQuestionIndex ||
      sessionFinished
    ) {
      return;
    }

    renderPreparedQuestion(question);

  } catch (error) {
    console.error("Question preparation failed:", error);

    if (requestToken !== renderRequestToken) return;

    questionArea.replaceChildren();

    questionArea.appendChild(
      createElement(
        "p",
        "warning-msg",
        `This question could not be prepared: ${error.message}`
      )
    );

    questionArea.appendChild(
      createElement(
        "p",
        "",
        "The question was not displayed because its global rotation could not be confirmed."
      )
    );

    const retryButton = createElement(
      "button",
      "retry-question",
      "Retry Reservation"
    );

    retryButton.type = "button";

    retryButton.addEventListener("click", () => {
      preparedQuestions.delete(index);
      preparingQuestionIndex = null;
      renderCurrentQuestion();
    });

    questionArea.appendChild(retryButton);

    showMessage(
      "Question preparation failed. Retry the reservation or finish the session."
    );

    const finishButton = createElement(
      "button",
      "finish-practice",
      "Finish Session"
    );

    finishButton.type = "button";
    finishButton.addEventListener("click", finishSession);

    questionArea.appendChild(finishButton);

  } finally {
    if (preparingQuestionIndex === index) {
      preparingQuestionIndex = null;
    }
  }
}

function renderPreparedQuestion(question) {
  if (!questionArea) return;

  answeringQuestion = false;

  const difficulty = Number(question.difficulty) || 1;
  const pointsAvailable = rewardPoints[difficulty] ?? 2;

  questionArea.replaceChildren();
  questionArea.classList.add("question-card-live");

  const progressWrap = createElement(
    "div",
    "question-progress-wrap"
  );

  const progressMeta = createElement(
    "div",
    "question-progress-meta"
  );

  progressMeta.appendChild(
    createElement(
      "span",
      "",
      `QUESTION ${currentQuestionIndex + 1} / ${currentQuestions.length}`
    )
  );

  const completion = Math.round(
    ((currentQuestionIndex + 1) / currentQuestions.length) * 100
  );

  progressMeta.appendChild(
    createElement("span", "", `${completion}%`)
  );

  const progressTrack = createElement(
    "div",
    "question-progress-track"
  );

  const progressFill = createElement(
    "div",
    "question-progress-fill"
  );

  progressFill.style.width = `${completion}%`;

  progressTrack.appendChild(progressFill);
  progressWrap.append(progressMeta, progressTrack);

  questionArea.appendChild(progressWrap);

  const header = createElement("div", "question-header");

  header.appendChild(
    createElement(
      "p",
      "hint",
      `${question.subject || "General"} · ${question.topic || "General"}`
    )
  );

  header.appendChild(
    createElement(
      "p",
      "hint",
      `${difficulty}★ · ${pointsAvailable} points available`
    )
  );

  header.appendChild(
    createElement(
      "p",
      "hint",
      `Algorithm Collapse · Cycle ${question.algorithmCollapse.cycle} · Variant ${question.algorithmCollapse.sequence}`
    )
  );

  questionArea.appendChild(header);

  questionArea.appendChild(
    createElement("p", "question-eyebrow", "YOUR NEXT CHALLENGE")
  );

  questionArea.appendChild(
    createElement("h2", "question-text", question.question)
  );

  if (question.image && question.id) {
    const imageContainer = createElement(
      "div",
      "question-image-container"
    );

    imageContainer.style.margin = "16px 0";
    imageContainer.style.textAlign = "center";
    imageContainer.style.width = "100%";

    const imageStatus = createElement(
      "p",
      "question-image-status",
      "Loading question image..."
    );

    imageStatus.setAttribute("aria-live", "polite");

    imageContainer.appendChild(imageStatus);
    questionArea.appendChild(imageContainer);

    getPublishedQuestionImage(
      question.originalQuestionId || question.id
    ).then(imageUrl => {
      if (!imageUrl) {
        imageContainer.remove();
        return;
      }

      const image = document.createElement("img");

      image.src = imageUrl;
      image.alt = "Illustration for the question";
      image.loading = "lazy";
      image.decoding = "async";

      image.style.display = "block";
      image.style.maxWidth = "100%";
      image.style.maxHeight = "420px";
      image.style.width = "auto";
      image.style.height = "auto";
      image.style.objectFit = "contain";
      image.style.margin = "0 auto";
      image.style.borderRadius = "12px";

      image.addEventListener("error", () => {
        console.warn(
          "The question image could not be displayed."
        );

        imageContainer.remove();
      });

      imageContainer.replaceChildren(image);
    });
  }

  const optionsContainer = createElement(
    "div",
    "question-options"
  );

  optionsContainer.id = "question-options";

  question.options.forEach((option, index) => {
    const button = createElement(
      "button",
      "answer-option",
      `${String.fromCharCode(65 + index)}. ${option}`
    );

    button.type = "button";
    button.dataset.optionIndex = String(index);

    button.addEventListener("click", () => {
      checkAnswer(index);
    });

    optionsContainer.appendChild(button);
  });

  questionArea.appendChild(optionsContainer);

  const feedback = createElement("div", "answer-feedback");
  feedback.id = "answer-feedback";
  feedback.setAttribute("aria-live", "polite");

  questionArea.appendChild(feedback);

  const nextButton = createElement(
    "button",
    "next-question",
    "Next Question"
  );

  nextButton.type = "button";
  nextButton.id = "next-question";
  nextButton.hidden = true;

  nextButton.addEventListener("click", () => {
    if (!answeringQuestion || sessionFinished) return;

    currentQuestionIndex++;
    renderCurrentQuestion();

    questionArea.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  });

  questionArea.appendChild(nextButton);

  const finishButton = createElement(
    "button",
    "finish-practice",
    "Finish Session"
  );

  finishButton.type = "button";
  finishButton.addEventListener("click", finishSession);

  questionArea.appendChild(finishButton);
}

/* -------------------------------------------------------
   SUBJECT AND TOPIC PERFORMANCE
------------------------------------------------------- */

function safeStatKey(value) {
  return (
    encodeURIComponent(
      String(value || "General").trim().toLowerCase()
    )
      .replace(/\./g, "%2E")
      .slice(0, 180) || "general"
  );
}

function recordSessionPerformance(question, isCorrect) {
  const subject =
    String(question.subject || "General").trim() || "General";

  const topic =
    String(question.topic || "General").trim() || "General";

  const subjectKey = safeStatKey(subject);
  const topicKey = safeStatKey(topic);

  if (!sessionSubjectStats.has(subjectKey)) {
    sessionSubjectStats.set(subjectKey, {
      subject,
      totalAnswered: 0,
      totalCorrect: 0,
      totalIncorrect: 0
    });
  }

  const subjectStats = sessionSubjectStats.get(subjectKey);

  subjectStats.totalAnswered++;

  if (isCorrect) {
    subjectStats.totalCorrect++;
  } else {
    subjectStats.totalIncorrect++;
  }

  const combinedTopicKey = `${subjectKey}__${topicKey}`;

  if (!sessionTopicStats.has(combinedTopicKey)) {
    sessionTopicStats.set(combinedTopicKey, {
      subject,
      topic,
      subjectKey,
      topicKey,
      totalAnswered: 0,
      totalCorrect: 0,
      totalIncorrect: 0
    });
  }

  const topicStats = sessionTopicStats.get(combinedTopicKey);

  topicStats.totalAnswered++;

  if (isCorrect) {
    topicStats.totalCorrect++;
  } else {
    topicStats.totalIncorrect++;
  }
}

/* -------------------------------------------------------
   ANSWER FEEDBACK
------------------------------------------------------- */

function getCorrectRemark(streak) {
  const remarks = [
    "Precisely answered.",
    "A sound answer. Keep that reasoning sharp.",
    "Well reasoned. You found the correct answer.",
    "Another concept understood.",
    "Good work. Your accuracy is holding up.",
    "Correct. Your understanding is taking shape.",
    "That is the right conclusion.",
    "Nicely solved. Move on to the next challenge."
  ];

  if (streak >= 10) {
    return "Ten in a row. Exceptional consistency.";
  }

  if (streak >= 5) {
    return "Five consecutive correct answers. Excellent momentum.";
  }

  if (streak >= 3) {
    return "Three in a row. Your streak is building.";
  }

  return remarks[Math.floor(Math.random() * remarks.length)];
}

function getIncorrectRemark() {
  const remarks = [
    "Not quite. Take a moment to understand the correct reasoning.",
    "That answer doesn't fit. Study the explanation before moving on.",
    "A missed question, but a useful opportunity to learn.",
    "Revisit the concept. Understanding the reason matters more than guessing.",
    "Incorrect. Pay attention to the distinction in the explanation."
  ];

  return remarks[Math.floor(Math.random() * remarks.length)];
}

function checkAnswer(selectedIndex) {
  if (answeringQuestion || sessionFinished) return;

  const question = preparedQuestions.get(currentQuestionIndex);

  if (
    !question ||
    question.algorithmCollapse?.enabled !== true
  ) {
    return;
  }

  if (
    !Number.isInteger(selectedIndex) ||
    selectedIndex < 0 ||
    selectedIndex >= question.options.length
  ) {
    return;
  }

  answeringQuestion = true;

  const optionButtons =
    questionArea.querySelectorAll("[data-option-index]");

  optionButtons.forEach(button => {
    button.disabled = true;
  });

  const isCorrect = selectedIndex === question.answerIndex;

  questionsAnswered++;

  if (isCorrect) {
    currentAnswerStreak++;

    bestAnswerStreak = Math.max(
      bestAnswerStreak,
      currentAnswerStreak
    );
  } else {
    currentAnswerStreak = 0;
  }

  updateStreakDisplay();
  recordSessionPerformance(question, isCorrect);

  const experience =
    factionExperience[currentFaction] ||
    factionExperience.independent;

  const feedback = $("answer-feedback");

  if (isCorrect) {
    correctAnswers++;

    const earnedPoints =
      rewardPoints[question.difficulty] ?? 2;

    sessionPointsEarned += earnedPoints;
    sessionXP += earnedPoints;

    const reaction = createElement(
      "div",
      "answer-celebration"
    );

    const copy = createElement(
      "div",
      "celebration-copy"
    );

    copy.appendChild(
      createElement(
        "strong",
        "",
        getCorrectRemark(currentAnswerStreak)
      )
    );

    copy.appendChild(
      createElement(
        "p",
        "",
        `${experience.correct} +${earnedPoints} points · +${earnedPoints} XP`
      )
    );

    if (currentAnswerStreak >= 3) {
      copy.appendChild(
        createElement(
          "p",
          "streak-callout",
          `${currentAnswerStreak} consecutive correct answers.`
        )
      );
    } else if (currentAnswerStreak === 2) {
      copy.appendChild(
        createElement(
          "p",
          "streak-callout",
          "One more correct answer to reach a three-answer streak."
        )
      );
    }

    reaction.appendChild(copy);
    feedback?.appendChild(reaction);

    optionButtons.forEach(button => {
      if (
        Number(button.dataset.optionIndex) ===
        question.answerIndex
      ) {
        button.classList.add("correct-answer");
      }
    });

  } else {
    sessionPointPenalties += 2;

    feedback?.appendChild(
      createElement(
        "p",
        "warning-msg",
        `${getIncorrectRemark()} A 2-point penalty has been recorded.`
      )
    );

    feedback?.appendChild(
      createElement(
        "p",
        "",
        `Correct answer: ${question.options[question.answerIndex]}`
      )
    );

    if (currentAnswerStreak > 0) {
      feedback?.appendChild(
        createElement(
          "p",
          "streak-reset-note",
          `Your ${currentAnswerStreak}-answer streak has ended. Your best streak remains ${bestAnswerStreak}.`
        )
      );
    }

    optionButtons.forEach(button => {
      const index = Number(button.dataset.optionIndex);

      if (index === question.answerIndex) {
        button.classList.add("correct-answer");
      }

      if (index === selectedIndex) {
        button.classList.add("incorrect-answer");
      }
    });

    incorrectQuestions.push({
      ...question,
      selectedAnswerIndex: selectedIndex
    });
  }

  if (question.explanation) {
    feedback?.appendChild(
      createElement(
        "p",
        "question-explanation",
        `Explanation: ${question.explanation}`
      )
    );
  }

  feedback?.appendChild(
    createElement(
      "p",
      "hint",
      `Session points change: ${getSessionPointsChange()}`
    )
  );

  feedback?.appendChild(
    createElement(
      "p",
      "hint",
      `Session XP earned: ${sessionXP}`
    )
  );

  const nextButton = $("next-question");

  if (nextButton) {
    nextButton.hidden = false;

    nextButton.textContent =
      currentQuestionIndex === currentQuestions.length - 1
        ? "View Results"
        : "Next Question";
  }

  const finishButton =
    questionArea.querySelector(".finish-practice");

  if (finishButton) {
    finishButton.hidden = true;
  }
}

/* -------------------------------------------------------
   MISTAKE RECORD KEYS
------------------------------------------------------- */

function safeKey(question) {
  const source = String(
    question.originalQuestionId ||
    question.id ||
    question.question ||
    "question"
  );

  return (
    source.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100) ||
    "question"
  );
}

/* -------------------------------------------------------
   SAVE SUBJECT AND TOPIC STATISTICS
------------------------------------------------------- */

async function savePerformanceStats(user) {
  const writes = [];

  for (const [key, stats] of sessionSubjectStats.entries()) {
    const statsRef = ref(
      database,
      `users/${user.uid}/subjectStats/${key}`
    );

    writes.push(
      runTransaction(
        statsRef,
        currentData => {
          const data = currentData || {};

          return {
            subject: stats.subject,

            totalAnswered:
              (Number(data.totalAnswered) || 0) +
              stats.totalAnswered,

            totalCorrect:
              (Number(data.totalCorrect) || 0) +
              stats.totalCorrect,

            totalIncorrect:
              (Number(data.totalIncorrect) || 0) +
              stats.totalIncorrect,

            updatedAt: new Date().toISOString()
          };
        },
        { applyLocally: false }
      )
    );
  }

  for (const stats of sessionTopicStats.values()) {
    const statsRef = ref(
      database,
      `users/${user.uid}/topicStats/${stats.subjectKey}/${stats.topicKey}`
    );

    writes.push(
      runTransaction(
        statsRef,
        currentData => {
          const data = currentData || {};

          return {
            subject: stats.subject,
            topic: stats.topic,

            totalAnswered:
              (Number(data.totalAnswered) || 0) +
              stats.totalAnswered,

            totalCorrect:
              (Number(data.totalCorrect) || 0) +
              stats.totalCorrect,

            totalIncorrect:
              (Number(data.totalIncorrect) || 0) +
              stats.totalIncorrect,

            updatedAt: new Date().toISOString()
          };
        },
        { applyLocally: false }
      )
    );
  }

  const results = await Promise.allSettled(writes);

  const failedWrites = results.filter(
    result => result.status === "rejected"
  );

  if (failedWrites.length) {
    console.error(
      `${failedWrites.length} performance statistic write(s) failed:`,
      failedWrites
    );
  }

  return failedWrites.length === 0;
}

/* -------------------------------------------------------
   SAVE PROGRESS TO FIREBASE
------------------------------------------------------- */

async function saveProgressToFirebase() {
  const user = auth.currentUser;

  if (!user || questionsAnswered === 0) {
    return {
      progressSaved: false,
      mistakesSaved: false,
      performanceSaved: false
    };
  }

  try {
    const progressRef = ref(
      database,
      `users/${user.uid}/progress`
    );

    const today = getLocalDateKey();
    const yesterday = getYesterdayDateKey();

    const transactionResult = await runTransaction(
      progressRef,
      currentData => {
        const data = currentData || {};

        const currentPoints = Math.max(
          0,
          Number(data.points) || 0
        );

        const newXP = Math.max(
          0,
          (Number(data.xp) || 0) + sessionXP
        );

        const officialLevel = String(data.level || "Basic");
        const officialStage = String(data.stage || "Standard");

        const progression = calculateProgression(
          newXP,
          officialLevel,
          officialStage
        );

        const previousBestStreak = Math.max(
          0,
          Number(data.bestAnswerStreak) || 0
        );

        const savedBestStreak = Math.max(
          previousBestStreak,
          bestAnswerStreak
        );

        const previousDailyStreak = Math.max(
          0,
          Number(data.dailyPracticeStreak) || 0
        );

        const previousPracticeDate =
          String(data.lastPracticeDate || "");

        let updatedDailyStreak;

        if (previousPracticeDate === today) {
          updatedDailyStreak = Math.max(1, previousDailyStreak);
        } else if (previousPracticeDate === yesterday) {
          updatedDailyStreak = previousDailyStreak + 1;
        } else {
          updatedDailyStreak = 1;
        }

        return {
          ...data,

          xp: newXP,

          /*
           * XP changes eligibility only.
           * Official level and stage remain unchanged until
           * the separate Advancement Exam process updates them.
           */
          level: officialLevel,
          stage: officialStage,

          nextLevelXP: progression.nextLevelXP,
          xpToNextLevel: progression.xpToNextLevel,
          levelProgress: progression.levelProgress,
          advancementEligible: progression.eligible,
          nextLevelName: progression.nextLevelName,

          points: Math.max(
            0,
            currentPoints + getSessionPointsChange()
          ),

          totalAnswered:
            (Number(data.totalAnswered) || 0) +
            questionsAnswered,

          totalCorrect:
            (Number(data.totalCorrect) || 0) +
            correctAnswers,

          sessionsCompleted:
            (Number(data.sessionsCompleted) || 0) + 1,

          bestAnswerStreak: savedBestStreak,
          dailyPracticeStreak: updatedDailyStreak,
          lastPracticeDate: today,

          lastActive: new Date().toISOString()
        };
      },
      { applyLocally: false }
    );

    if (!transactionResult.committed) {
      throw new Error("Progress could not be committed.");
    }

    const savedProgress =
      transactionResult.snapshot.val() || {};

    bestAnswerStreak = Math.max(
      bestAnswerStreak,
      Number(savedProgress.bestAnswerStreak) || 0
    );

    dailyPracticeStreak =
      Number(savedProgress.dailyPracticeStreak) || 0;

    updateStreakDisplay();

    const savedProgression = calculateProgression(
      savedProgress.xp,
      savedProgress.level,
      savedProgress.stage
    );

    let performanceSaved = true;

    try {
      performanceSaved = await savePerformanceStats(user);
    } catch (error) {
      performanceSaved = false;
      console.error(
        "Subject/topic performance statistics could not be saved:",
        error
      );
    }

    let mistakesSaved = true;

    for (const question of incorrectQuestions) {
      try {
        await set(
          ref(
            database,
            `users/${user.uid}/mistakes/${safeKey(question)}`
          ),
          {
            questionId: String(
              question.originalQuestionId ||
              question.id ||
              "unknown"
            ),

            questionText: String(question.question || ""),

            subject: String(question.subject || ""),
            topic: String(question.topic || ""),

            options: Array.isArray(question.options)
              ? question.options
              : [],

            selectedAnswerIndex: Number(
              question.selectedAnswerIndex
            ),

            correctAnswerIndex: Number(question.answerIndex),

            correctAnswer: String(
              question.options?.[question.answerIndex] || ""
            ),

            explanation: String(question.explanation || ""),
            difficulty: Number(question.difficulty) || 1,

            algorithmCollapseVariantId:
              question.algorithmCollapse?.variantId || null,

            failedAt: new Date().toISOString()
          }
        );

      } catch (error) {
        mistakesSaved = false;

        console.error(
          "Progress was saved, but a mistake record failed:",
          error
        );
      }
    }

    return {
      progressSaved: true,
      mistakesSaved,
      performanceSaved,

      progression: {
        level: savedProgression.level,
        stage: savedProgression.stage,
        xp: savedProgress.xp,
        nextLevelXP: savedProgression.nextLevelXP,
        nextLevelName: savedProgression.nextLevelName,
        xpToNextLevel: savedProgression.xpToNextLevel,
        levelProgress: savedProgression.levelProgress,
        eligible: savedProgression.eligible
      }
    };

  } catch (error) {
    console.error("Failed to save progress:", error);

    return {
      progressSaved: false,
      mistakesSaved: false,
      performanceSaved: false,
      error
    };
  }
}

/* -------------------------------------------------------
   RESULTS DISPLAY
------------------------------------------------------- */

function appendResultStat(container, label, value) {
  const item = createElement("div", "result-stat");

  item.appendChild(
    createElement("span", "result-stat-label", label)
  );

  item.appendChild(
    createElement("strong", "result-stat-value", String(value))
  );

  container.appendChild(item);
}

function getResultHeadline(accuracy, answered) {
  if (!answered) return "Session ended.";
  if (accuracy >= 90) return "Exceptional performance.";
  if (accuracy >= 80) return "Outstanding session.";
  if (accuracy >= 65) return "Strong progress.";
  if (accuracy >= 50) return "A good foundation to build on.";

  return "A useful session for identifying what to improve.";
}

async function finishSession() {
  if (sessionFinished || savingSession) return;

  sessionFinished = true;
  savingSession = true;
  renderRequestToken++;

  const accuracy = questionsAnswered
    ? Math.round((correctAnswers / questionsAnswered) * 100)
    : 0;

  if (questionArea) {
    questionArea.querySelectorAll("button").forEach(button => {
      button.disabled = true;
    });
  }

  let saveResult = {
    progressSaved: false,
    mistakesSaved: false,
    performanceSaved: false
  };

  if (questionsAnswered > 0 && auth.currentUser) {
    showMessage("Saving your progress...");
    saveResult = await saveProgressToFirebase();
  }

  if (!resultsArea) {
    createQuestionInterface();
  }

  if (!resultsArea) {
    showMessage(
      "Session finished, but the results panel is unavailable."
    );

    savingSession = false;
    return;
  }

  resultsArea.replaceChildren();
  resultsArea.hidden = false;

  resultsArea.appendChild(
    createElement("p", "question-eyebrow", "SESSION REPORT")
  );

  resultsArea.appendChild(
    createElement("h2", "", "Practice Session Complete")
  );

  if (questionsAnswered === 0) {
    resultsArea.appendChild(
      createElement(
        "p",
        "",
        "You haven't answered any questions in this session."
      )
    );

  } else {
    const resultHero = createElement("div", "results-hero");

    resultHero.appendChild(
      createElement(
        "p",
        "results-headline",
        getResultHeadline(accuracy, questionsAnswered)
      )
    );

    resultHero.appendChild(
      createElement(
        "p",
        "",
        `${accuracy}% accuracy across ${questionsAnswered} answered questions.`
      )
    );

    resultsArea.appendChild(resultHero);

    const resultStats = createElement("div", "results-stats");

    const resultRows = [
      ["Questions answered", questionsAnswered],
      ["Questions in set", currentQuestions.length],
      ["Algorithm Collapse variants", preparedQuestions.size],
      ["Correct answers", correctAnswers],
      ["Incorrect answers", questionsAnswered - correctAnswers],
      ["Accuracy", `${accuracy}%`],
      ["Best answer streak", bestAnswerStreak],
      ["Daily practice streak", dailyPracticeStreak],
      ["Session XP earned", sessionXP],
      ["Points earned", sessionPointsEarned],
      ["Points penalties", sessionPointPenalties],
      ["Net session points change", getSessionPointsChange()]
    ];

    for (const [label, value] of resultRows) {
      appendResultStat(resultStats, label, value);
    }

    resultsArea.appendChild(resultStats);

    if (saveResult.progressSaved && saveResult.progression) {
      const progression = saveResult.progression;

      resultsArea.appendChild(
        createElement(
          "h3",
          "",
          `Current Level: ${progression.level}`
        )
      );

      if (
        progression.level === "Genius" &&
        progression.stage === "Hell"
      ) {
        resultsArea.appendChild(
          createElement(
            "p",
            "warning-msg",
            "HELL STAGE — You have entered the stage between Genius and Hell-Mastery."
          )
        );

      } else if (progression.level === "Hell-Mastery") {
        resultsArea.appendChild(
          createElement(
            "p",
            "success-msg",
            "Hell-Mastery achieved."
          )
        );
      }

      if (progression.nextLevelXP !== null) {
        if (progression.eligible) {
          resultsArea.appendChild(
            createElement(
              "p",
              "success-msg",
              `You have reached the XP requirement for ${progression.nextLevelName}. You are eligible to take the advancement exam. Your official level has not changed.`
            )
          );

          const advancementLink = createElement(
            "a",
            "advancement-exam-link",
            "Go to Advancement Exam"
          );

          advancementLink.href = "exam.html?mode=advancement";
          advancementLink.style.display = "inline-block";
          advancementLink.style.marginTop = "10px";

          resultsArea.appendChild(advancementLink);

        } else {
          resultsArea.appendChild(
            createElement(
              "p",
              "",
              `${progression.xpToNextLevel.toLocaleString()} XP remaining before you become eligible for the ${progression.nextLevelName} advancement exam.`
            )
          );
        }

        resultsArea.appendChild(
          createElement(
            "p",
            "hint",
            `Progress towards the next advancement requirement: ${progression.levelProgress}%`
          )
        );

      } else {
        resultsArea.appendChild(
          createElement(
            "p",
            "",
            "You have reached the highest current level."
          )
        );
      }
    }

    let saveMessage;
    let saveClass;

    if (!auth.currentUser) {
      saveMessage =
        "Guest session: your results are displayed, but were not saved to an account.";

      saveClass = "warning-msg";

    } else if (!saveResult.progressSaved) {
      saveMessage =
        "Your results are displayed, but progress could not be confirmed as saved. Check your connection and Firebase permissions.";

      saveClass = "warning-msg";

    } else if (!saveResult.mistakesSaved) {
      saveMessage =
        "Your progress was saved, but one or more mistake records could not be saved.";

      saveClass = "warning-msg";

    } else if (!saveResult.performanceSaved) {
      saveMessage =
        "Your progress and mistakes were saved, but subject/topic statistics could not be fully saved.";

      saveClass = "warning-msg";

    } else {
      saveMessage =
        "Your progress, streaks, mistakes and subject/topic statistics have been saved.";

      saveClass = "success-msg";
    }

    resultsArea.appendChild(
      createElement("p", saveClass, saveMessage)
    );

    if (sessionSubjectStats.size) {
      resultsArea.appendChild(
        createElement("h3", "", "Subject Performance")
      );

      for (const stats of sessionSubjectStats.values()) {
        const percentage = stats.totalAnswered
          ? Math.round(
              (stats.totalCorrect / stats.totalAnswered) * 100
            )
          : 0;

        resultsArea.appendChild(
          createElement(
            "p",
            "",
            `${stats.subject}: ${stats.totalCorrect}/${stats.totalAnswered} correct (${percentage}%)`
          )
        );
      }
    }

    if (sessionTopicStats.size) {
      resultsArea.appendChild(
        createElement("h3", "", "Topic Performance")
      );

      for (const stats of sessionTopicStats.values()) {
        const percentage = stats.totalAnswered
          ? Math.round(
              (stats.totalCorrect / stats.totalAnswered) * 100
            )
          : 0;

        resultsArea.appendChild(
          createElement(
            "p",
            "",
            `${stats.topic}: ${stats.totalCorrect}/${stats.totalAnswered} correct (${percentage}%)`
          )
        );
      }
    }

    if (incorrectQuestions.length) {
      resultsArea.appendChild(
        createElement(
          "p",
          "warning-msg",
          `${incorrectQuestions.length} question(s) were answered incorrectly. Review their explanations and saved mistake records.`
        )
      );
    }
  }

  const encouragement =
    accuracy >= 80 && questionsAnswered > 0
      ? "Excellent work. Keep building on what you've learned."
      : accuracy >= 50
        ? "Good effort. Review the explanations and keep practising."
        : questionsAnswered > 0
          ? "Use the explanations to strengthen your understanding before trying again."
          : "Choose your subject and difficulty to begin practising.";

  resultsArea.appendChild(
    createElement("p", "", encouragement)
  );

  const restartButton = createElement(
    "button",
    "restart-practice",
    "Practise Again"
  );

  restartButton.type = "button";

  restartButton.addEventListener("click", () => {
    if (savingSession) return;

    resetSession();

    showMessage(
      "Choose your settings, then find questions."
    );

    mainContainer?.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  });

  resultsArea.appendChild(restartButton);

  resultsArea.scrollIntoView({
    behavior: "smooth",
    block: "start"
  });

  showMessage("Practice session completed.");
  savingSession = false;
}

/* -------------------------------------------------------
   INITIALIZATION
------------------------------------------------------- */

createQuestionInterface();

updateCatalogueStatus();
updateStreakDisplay();

showMessage(
  "Choose a subject, topic and star level to begin."
);

findButton?.addEventListener("click", loadQuestions);

loadUserFaction()
  .then(faction => {
    window.dispatchEvent(
      new CustomEvent("hc:faction-loaded", {
        detail: { faction }
      })
    );
  })
  .catch(error => {
    console.warn(
      "Faction initialization failed:",
      error
    );
  });
