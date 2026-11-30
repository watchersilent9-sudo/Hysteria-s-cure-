/*
 * Hysteria's Cure — Practice Question Engine
 * Local-first question loading, seven-star selection,
 * scoring, explanations, mistake tracking and progress saving.
 * Includes automatic XP progression, subject/topic statistics,
 * answer streaks and enhanced practice feedback.
 */

import { selectPracticeSetAsync } from "./question-selector.js";
import { validateQuestionCatalogue } from "./question-catalogue.js";
import { auth, database } from "./firebase-client.js";
import {
  ref,
  get,
  set,
  runTransaction
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";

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

const rewardPoints = {
  1: 2,
  2: 5,
  3: 10,
  4: 15,
  5: 20,
  6: 20,
  7: 20
};

/*
 * LEVEL AND STAGE PROGRESSION
 *
 * Hell is a stage within Genius, not a separate level.
 */

const progressionThresholds = {
  basic: 0,
  intermediate: 500,
  mastery: 7500,
  genius: 30000,
  hell: 70000,
  hellMastery: 100000
};

function calculateProgression(totalXP) {
  const xp = Math.max(0, Number(totalXP) || 0);

  let level;
  let stage;
  let currentThreshold;
  let nextThreshold;

  if (xp >= progressionThresholds.hellMastery) {
    level = "Hell-Mastery";
    stage = "Hell-Mastery";
    currentThreshold = progressionThresholds.hellMastery;
    nextThreshold = null;
  } else if (xp >= progressionThresholds.hell) {
    level = "Genius";
    stage = "Hell";
    currentThreshold = progressionThresholds.hell;
    nextThreshold = progressionThresholds.hellMastery;
  } else if (xp >= progressionThresholds.genius) {
    level = "Genius";
    stage = "Standard";
    currentThreshold = progressionThresholds.genius;
    nextThreshold = progressionThresholds.hell;
  } else if (xp >= progressionThresholds.mastery) {
    level = "Mastery";
    stage = "Standard";
    currentThreshold = progressionThresholds.mastery;
    nextThreshold = progressionThresholds.genius;
  } else if (xp >= progressionThresholds.intermediate) {
    level = "Intermediate";
    stage = "Standard";
    currentThreshold = progressionThresholds.intermediate;
    nextThreshold = progressionThresholds.mastery;
  } else {
    level = "Basic";
    stage = "Standard";
    currentThreshold = progressionThresholds.basic;
    nextThreshold = progressionThresholds.intermediate;
  }

  const xpIntoStage = xp - currentThreshold;
  const xpRequired = nextThreshold === null
    ? 0
    : nextThreshold - currentThreshold;

  const xpToNextLevel = nextThreshold === null
    ? 0
    : Math.max(0, nextThreshold - xp);

  const levelProgress = nextThreshold === null
    ? 100
    : Math.min(
        100,
        Math.floor((xpIntoStage / xpRequired) * 100)
      );

  return {
    level,
    stage,
    nextLevelXP: nextThreshold,
    xpToNextLevel,
    levelProgress
  };
}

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
      "Correct! Think about the principle behind your answer.",
    incorrect:
      "Not quite. Re-examine the explanation and identify the concept you missed."
  },

  gamers: {
    name: "Gamers",
    introduction:
      "Choose normal practice or challenge a simulated bot in a timed duel.",
    correct:
      "Correct! Points added to your score.",
    incorrect:
      "Incorrect. Review the answer and learn from the mistake."
  },

  "movie-lovers": {
    name: "Movie Lovers",
    introduction:
      "Examine the clues, connect the details, and work out why the answer makes sense.",
    correct:
      "Correct! You found the right answer.",
    incorrect:
      "That wasn't the right answer. Re-examine the clues and explanation."
  },

  independent: {
    name: "Independent",
    introduction:
      "Your practice, your approach. Build your understanding one question at a time.",
    correct:
      "Correct! Keep building your understanding.",
    incorrect:
      "Not quite. Review the explanation and try applying the concept again."
  }
};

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

/*
 * Session-only performance collection.
 *
 * These Maps collect answered questions by subject and topic.
 * Firebase receives the aggregated totals when the session ends.
 */

let sessionSubjectStats = new Map();
let sessionTopicStats = new Map();

let loadingQuestions = false;
let answeringQuestion = false;
let sessionFinished = false;
let savingSession = false;

let questionArea = null;
let resultsArea = null;

function getSessionPointsChange() {
  return sessionPointsEarned - sessionPointPenalties;
}

/* -------------------------------------------------------
   STREAK SYSTEM
------------------------------------------------------- */

function updateStreakDisplay() {
  const current = $("streak-current");
  const best = $("streak-best");
  const daily = $("streak-daily");

  if (current) {
    current.textContent = String(currentAnswerStreak);
  }

  if (best) {
    best.textContent = String(bestAnswerStreak);
  }

  if (daily) {
    daily.textContent = String(dailyPracticeStreak);
  }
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
    console.warn(
      "Could not load streak profile:",
      error
    );
  }
}

/* -------------------------------------------------------
   GENERAL UTILITIES
------------------------------------------------------- */

function createElement(tag, className = "", text = "") {
  const element = document.createElement(tag);

  if (className) {
    element.className = className;
  }

  if (text !== "") {
    element.textContent = text;
  }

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
    ? "Loading questions..."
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

/* -------------------------------------------------------
   SESSION RESET
------------------------------------------------------- */

function resetSession() {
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
        Number.parseInt(
          questionCountSelect?.value || "10",
          10
        ) || 10
      )
    );

    const strategy = practiceStrategy?.value || "random";

    if (
      !["random", "progressive", "challenge"].includes(strategy)
    ) {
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

    const questions = await withTimeout(
      selectPracticeSetAsync(filters),
      9000,
      "Question loading took too long. Please try again."
    );

    currentQuestions = Array.isArray(questions)
      ? questions.filter(isUsableQuestion)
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

    if (!currentQuestions.length) {
      showMessage(
        "No usable questions matched your subject, topic and star level. Try another search or difficulty."
      );

      return;
    }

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
            mode: gameMode
          }
        })
      );

      showMessage("Quick Duel started!");
      return;
    }

    if (questionArea) {
      questionArea.hidden = false;
    }

    if (resultsArea) {
      resultsArea.hidden = true;
      resultsArea.replaceChildren();
    }

    const experience =
      factionExperience[currentFaction] ||
      factionExperience.independent;

    showMessage(
      `${experience.name}: ${currentQuestions.length} question(s) found at ${selectedDifficulty}★ — ${difficultyDescriptions[selectedDifficulty]}.`
    );

    renderCurrentQuestion();

    questionArea?.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  } catch (error) {
    console.error("Question engine error:", error);

    showMessage(
      error.message ||
      "Something went wrong while loading questions."
    );
  } finally {
    loadingQuestions = false;
    setButtonBusy(false);
  }
}

function isUsableQuestion(question) {
  if (!question || typeof question !== "object") {
    return false;
  }

  if (
    typeof question.question !== "string" ||
    !question.question.trim()
  ) {
    return false;
  }

  if (
    !Array.isArray(question.options) ||
    question.options.length < 2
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
    question.options.every(option => typeof option === "string")
  );
}

/* -------------------------------------------------------
   QUESTION RENDERING
------------------------------------------------------- */

function renderCurrentQuestion() {
  if (!questionArea) return;

  if (currentQuestionIndex >= currentQuestions.length) {
    finishSession();
    return;
  }

  answeringQuestion = false;

  const question = currentQuestions[currentQuestionIndex];
  const difficulty = Number(question.difficulty) || 1;
  const pointsAvailable = rewardPoints[difficulty] ?? 2;

  questionArea.replaceChildren();
  questionArea.classList.add("question-card-live");

  /*
   * Progress indicator
   */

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
    createElement(
      "span",
      "",
      `${completion}%`
    )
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

  /*
   * Question metadata
   */

  const header = createElement("div", "question-header");

  header.appendChild(
    createElement(
      "p",
      "hint",
      `Question ${currentQuestionIndex + 1} of ${currentQuestions.length}`
    )
  );

  header.appendChild(
    createElement(
      "p",
      "hint",
      `${question.subject || "General"} · ${question.topic || "General"} · ${difficulty}★`
    )
  );

  header.appendChild(
    createElement(
      "p",
      "hint",
      `Points available: ${pointsAvailable}`
    )
  );

  questionArea.appendChild(header);

  questionArea.appendChild(
    createElement(
      "p",
      "question-eyebrow",
      "YOUR NEXT CHALLENGE"
    )
  );

  questionArea.appendChild(
    createElement(
      "h2",
      "question-text",
      question.question
    )
  );

  /*
   * Answer options
   */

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

  /*
   * Answer feedback
   */

  const feedback = createElement(
    "div",
    "answer-feedback"
  );

  feedback.id = "answer-feedback";
  feedback.setAttribute("aria-live", "polite");

  questionArea.appendChild(feedback);

  /*
   * Next question button
   */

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

  /*
   * Finish button
   */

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

/*
 * Firebase Realtime Database keys cannot contain certain characters.
 * URI encoding keeps subject/topic names safe for use as keys.
 */

function safeStatKey(value) {
  return (
    encodeURIComponent(
      String(value || "General").trim().toLowerCase()
    )
      .replace(/\./g, "%2E")
      .slice(0, 180) || "general"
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
   ANSWER FEEDBACK AND STREAK UPDATES
------------------------------------------------------- */

function checkAnswer(selectedIndex) {
  if (answeringQuestion || sessionFinished) return;

  const question = currentQuestions[currentQuestionIndex];

  if (!question) return;

  answeringQuestion = true;

  const optionButtons =
    questionArea.querySelectorAll("[data-option-index]");

  optionButtons.forEach(button => {
    button.disabled = true;
  });

  const isCorrect = selectedIndex === question.answerIndex;

  questionsAnswered++;

  /*
   * Update consecutive correct-answer streak.
   */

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

    const celebrations = [
      ["🎯", "Bullseye! That's exactly right."],
      ["🔥", "You're on fire! Keep that momentum."],
      ["⚡", "Brilliant! Quick thinking."],
      ["🧠", "Knowledge unlocked!"],
      ["🚀", "Another one secured!"],
      ["🏆", "Excellent work. Keep progressing."],
      ["✨", "Beautifully done!"],
      ["💡", "You connected the dots!"]
    ];

    const celebration =
      celebrations[
        Math.floor(Math.random() * celebrations.length)
      ];

    const reaction = createElement(
      "div",
      "answer-celebration"
    );

    reaction.appendChild(
      createElement(
        "span",
        "celebration-emoji",
        celebration[0]
      )
    );

    const copy = createElement(
      "div",
      "celebration-copy"
    );

    copy.appendChild(
      createElement(
        "strong",
        "",
        celebration[1]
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
          `🔥 ${currentAnswerStreak} correct answers in a row!`
        )
      );
    } else if (currentAnswerStreak === 2) {
      copy.appendChild(
        createElement(
          "p",
          "streak-callout",
          "One more correct answer to reach a 3-answer streak!"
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
        `${experience.incorrect} A 2-point penalty has been recorded.`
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

  /*
   * Explanation
   */

  if (question.explanation) {
    feedback?.appendChild(
      createElement(
        "p",
        "question-explanation",
        `Explanation: ${question.explanation}`
      )
    );
  }

  /*
   * Session totals
   */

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

  /*
   * Reveal next question button.
   */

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
    question.id || question.question || "question"
  );

  return (
    source.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100) ||
    "question"
  );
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

    /*
     * Capture the dates once for this save operation.
     * This prevents a date change during a transaction retry
     * from producing inconsistent daily streak calculations.
     */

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

        const progression = calculateProgression(newXP);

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
          /*
           * Multiple sessions on the same day
           * do not increase the daily streak.
           */
          updatedDailyStreak = Math.max(
            1,
            previousDailyStreak
          );
        } else if (previousPracticeDate === yesterday) {
          updatedDailyStreak =
            previousDailyStreak + 1;
        } else {
          updatedDailyStreak = 1;
        }

        return {
          ...data,

          xp: newXP,

          level: progression.level,
          stage: progression.stage,
          nextLevelXP: progression.nextLevelXP,
          xpToNextLevel: progression.xpToNextLevel,
          levelProgress: progression.levelProgress,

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

    /*
     * Refresh the displayed streaks from the committed data.
     */

    bestAnswerStreak = Math.max(
      bestAnswerStreak,
      Number(savedProgress.bestAnswerStreak) || 0
    );

    dailyPracticeStreak =
      Number(savedProgress.dailyPracticeStreak) || 0;

    updateStreakDisplay();

    /*
     * Save subject and topic performance.
     */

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

    /*
     * Save incorrect answers for later review.
     */

    let mistakesSaved = true;

    for (const question of incorrectQuestions) {
      try {
        await set(
          ref(
            database,
            `users/${user.uid}/mistakes/${safeKey(question)}`
          ),
          {
            questionId: String(question.id || "unknown"),
            questionText: String(question.question || ""),
            subject: String(question.subject || ""),
            topic: String(question.topic || ""),
            options: Array.isArray(question.options)
              ? question.options
              : [],
            selectedAnswerIndex: Number(
              question.selectedAnswerIndex
            ),
            correctAnswerIndex: Number(
              question.answerIndex
            ),
            correctAnswer: String(
              question.options?.[question.answerIndex] || ""
            ),
            explanation: String(question.explanation || ""),
            difficulty: Number(question.difficulty) || 1,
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
        level: savedProgress.level,
        stage: savedProgress.stage,
        xp: savedProgress.xp,
        nextLevelXP: savedProgress.nextLevelXP,
        xpToNextLevel: savedProgress.xpToNextLevel,
        levelProgress: savedProgress.levelProgress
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
   SESSION RESULTS
------------------------------------------------------- */

async function finishSession() {
  if (sessionFinished || savingSession) return;

  sessionFinished = true;
  savingSession = true;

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
    createElement(
      "h2",
      "",
      "Practice Session Complete"
    )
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
    /*
     * Results highlight
     */

    const resultHero = createElement(
      "div",
      "results-hero"
    );

    const resultEmoji =
      accuracy >= 80
        ? "🏆"
        : accuracy >= 50
          ? "🌟"
          : "📚";

    const resultHeadline =
      accuracy >= 80
        ? "Outstanding session!"
        : accuracy >= 50
          ? "Good progress. Keep going!"
          : "Every attempt is a step forward.";

    resultHero.appendChild(
      createElement(
        "span",
        "results-emoji",
        resultEmoji
      )
    );

    resultHero.appendChild(
      createElement(
        "p",
        "results-headline",
        resultHeadline
      )
    );

    resultsArea.appendChild(resultHero);

    /*
     * Session statistics
     */

    const resultRows = [
      ["Questions answered", questionsAnswered],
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

    const resultStats = createElement(
      "div",
      "results-stats"
    );

    for (const [label, value] of resultRows) {
      const resultItem = createElement(
        "div",
        "result-stat"
      );

      resultItem.appendChild(
        createElement(
          "span",
          "result-stat-label",
          label
        )
      );

      resultItem.appendChild(
        createElement(
          "strong",
          "result-stat-value",
          String(value)
        )
      );

      resultStats.appendChild(resultItem);
    }

    resultsArea.appendChild(resultStats);

    /*
     * Progression information
     */

    if (saveResult.progressSaved && saveResult.progression) {
      const progression = saveResult.progression;

      resultsArea.appendChild(
        createElement(
          "h3",
          "",
          `Current Level: ${progression.level}`
        )
      );

      if (progression.stage === "Hell") {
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
        resultsArea.appendChild(
          createElement(
            "p",
            "",
            `${progression.xpToNextLevel.toLocaleString()} XP remaining until the next milestone.`
          )
        );

        resultsArea.appendChild(
          createElement(
            "p",
            "hint",
            `Progress to next milestone: ${progression.levelProgress}%`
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

    /*
     * Save status
     */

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
      createElement(
        "p",
        saveClass,
        saveMessage
      )
    );
  }

  /*
   * Encouragement
   */

  const encouragement =
    accuracy >= 80 && questionsAnswered > 0
      ? "Excellent work. Keep building on what you've learned."
      : accuracy >= 50
        ? "Good effort. Review the explanations and keep practising."
        : questionsAnswered > 0
          ? "Use the explanations to strengthen your understanding before trying again."
          : "Choose your subject and difficulty to begin practising.";

  resultsArea.appendChild(
    createElement(
      "p",
      "",
      encouragement
    )
  );

  /*
   * Restart button
   */

  const restartButton = createElement(
    "button",
    "",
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
