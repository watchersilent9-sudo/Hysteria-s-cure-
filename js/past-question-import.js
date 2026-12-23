
/*
 * HYSTERIA'S CURE
 * Past Question PDF Importer
 *
 * Version: 1.0 — Importer Repair
 *
 * Responsibilities:
 * - Extract text from question PDFs.
 * - Preserve page references.
 * - Detect question years and question numbers.
 * - Parse four-option multiple-choice questions.
 * - Support separate answer-key PDFs.
 * - Allow manual editing before submission.
 * - Detect duplicates within the current import.
 * - Support synthetic testing without copyrighted material.
 * - Upload optional question images to Supabase.
 * - Submit records to Firebase pendingQuestions only.
 *
 * IMPORTANT:
 * This file does not publish questions directly to questionBank.
 */

import { auth, database } from "./firebase-client.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";

import {
    ref,
    push,
    update
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";

import * as pdfjsLib from
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";


/* =========================================================
   CONFIGURATION
========================================================= */

const ADMIN_UID = "RtaLjBtKSUgRnWB7ag06CLRCStM2";

const SUPABASE_ASSET_URL =
    "https://iltnklpuyifvnojiqrkh.supabase.co/functions/v1/manage-question-assets";

const SUPABASE_PUBLISHABLE_KEY =
    "sb_publishable_wMSMx1WpGWn7Tk0zBUDAhg_Jlj8RWDO";

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const elements = {
    pdfFile: document.getElementById("pdf-file"),
    answerFile: document.getElementById("answer-file"),
    subject: document.getElementById("subject"),
    yearRange: document.getElementById("year-range"),

    extract: document.getElementById("extract"),
    addSynthetic: document.getElementById("add-synthetic"),

    status: document.getElementById("status"),

    answerFormat: document.getElementById("answer-format"),
    matchAnswers: document.getElementById("match-answers"),

    rightsConfirmed: document.getElementById("rights-confirmed"),

    reviewList: document.getElementById("review-list"),
    submitReviewed: document.getElementById("submit-reviewed"),

    answerPagesContainer:
        document.getElementById("answer-pages-container"),

    answerPagesList:
        document.getElementById("answer-pages-list")
};


const requiredElements = [
    "pdfFile",
    "answerFile",
    "subject",
    "yearRange",
    "extract",
    "addSynthetic",
    "status",
    "answerFormat",
    "matchAnswers",
    "rightsConfirmed",
    "reviewList",
    "submitReviewed",
    "answerPagesContainer",
    "answerPagesList"
];

const missingElements = requiredElements.filter(
    key => !elements[key]
);

if (missingElements.length) {
    throw new Error(
        "Past Question Importer is missing HTML elements: " +
        missingElements.join(", ")
    );
}


/* =========================================================
   APPLICATION STATE
========================================================= */

let currentUser = null;

let extractedQuestions = [];

let answerKey = {};

let answerPDFPages = [];

let pdfDerived = false;

let syntheticMode = false;

let extractionWarnings = [];

let isSubmitting = false;


/* =========================================================
   GENERAL HELPERS
========================================================= */

function showStatus(message, error = false) {
    elements.status.textContent = message;

    elements.status.style.color = error
        ? "#d9534f"
        : "inherit";
}


function isAdmin() {
    return Boolean(
        currentUser &&
        auth.currentUser &&
        currentUser.uid === ADMIN_UID &&
        auth.currentUser.uid === ADMIN_UID
    );
}


function cleanText(value) {
    return String(value ?? "")
        .replace(/\u00a0/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}


function validYear(value) {
    return /^\d{4}$/.test(String(value)) &&
        Number(value) >= 1900 &&
        Number(value) <= 2099;
}


function getSingleYearFallback() {
    const value = cleanText(elements.yearRange.value);

    if (validYear(value)) {
        return value;
    }

    return "";
}


function getYearRangeDescription() {
    return cleanText(elements.yearRange.value);
}


function makeQuestionId(question) {
    return `${question.year || "unknown"}:${question.number || "unknown"}`;
}


/* =========================================================
   ADMIN AUTHENTICATION
========================================================= */

onAuthStateChanged(auth, user => {
    currentUser = user;

    if (!isAdmin()) {
        elements.extract.disabled = true;
        elements.addSynthetic.disabled = true;
        elements.matchAnswers.disabled = true;
        elements.submitReviewed.disabled = true;

        showStatus(
            "Access denied. Administrator login required.",
            true
        );

        return;
    }

    elements.extract.disabled = false;
    elements.addSynthetic.disabled = false;
    elements.matchAnswers.disabled = false;

    updateSubmitButton();

    showStatus(
        "Administrator verified. Importer is ready."
    );
});


/* =========================================================
   PDF EXTRACTION
========================================================= */

/*
 * Extracts text while retaining its approximate visual position.
 *
 * Items are sorted by their horizontal position within each
 * visual line. This is more reliable than relying on the
 * original PDF text-item order.
 *
 * This is text extraction, not OCR.
 * Scanned image-only PDFs need OCR before importing.
 */

async function extractPDFDocument(file) {
    if (!file) {
        throw new Error("Select a PDF file.");
    }

    const isPDF =
        file.type === "application/pdf" ||
        file.name.toLowerCase().endsWith(".pdf");

    if (!isPDF) {
        throw new Error("The selected file must be a PDF.");
    }

    const buffer = await file.arrayBuffer();

    const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buffer)
    });

    const pdf = await loadingTask.promise;

    const pages = [];

    let pagesWithText = 0;

    for (
        let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++
    ) {
        const page = await pdf.getPage(pageNumber);

        const viewport = page.getViewport({
            scale: 1
        });

        const content = await page.getTextContent();

        const items = content.items
            .filter(item =>
                item &&
                typeof item.str === "string" &&
                item.str.trim()
            )
            .map(item => ({
                text: cleanText(item.str),
                x: Number(item.transform?.[4] || 0),
                y: Number(item.transform?.[5] || 0)
            }));

        /*
         * Group nearby text items into visual lines.
         * A small tolerance accommodates normal PDF spacing.
         */

        const groupedLines = [];

        for (const item of items) {
            let target = groupedLines.find(line =>
                Math.abs(line.y - item.y) <= 3.5
            );

            if (!target) {
                target = {
                    y: item.y,
                    items: []
                };

                groupedLines.push(target);
            }

            target.items.push(item);
        }

        groupedLines.sort((a, b) => b.y - a.y);

        const lines = groupedLines.map(group => {
            group.items.sort((a, b) => a.x - b.x);

            return {
                text: cleanText(
                    group.items.map(item => item.text).join(" ")
                ),
                page: pageNumber,
                y: group.y
            };
        }).filter(line => line.text);

        if (lines.length) {
            pagesWithText++;
        }

        pages.push({
            page: pageNumber,
            width: viewport.width,
            height: viewport.height,
            lines
        });
    }

    if (!pagesWithText) {
        throw new Error(
            "No selectable text was found. This PDF may be scanned or image-only. OCR is required before importing it."
        );
    }

    return {
        pages,
        pageCount: pdf.numPages,
        pagesWithText
    };
}


/* =========================================================
   YEAR DETECTION
========================================================= */

function detectYearFromLine(text) {
    const value = String(text || "");

    const yearMatch = value.match(
        /\b(19|20)\d{2}\b/
    );

    if (!yearMatch) return "";

    const looksLikeHeading =
        /JAMB|UTME|WAEC|NECO|YEAR|QUESTIONS|PAPER|OBJECTIVE|EXAMINATION/i
            .test(value);

    return looksLikeHeading
        ? yearMatch[0]
        : "";
}


/* =========================================================
   QUESTION PARSING
========================================================= */

function parseQuestions(pages) {
    const questions = [];

    let current = null;

    const fallbackYear = getSingleYearFallback();

    function finishCurrent() {
        if (!current) return;

        current.question = cleanText(current.question);

        current.options = current.options.map(cleanText);

        if (current.question || current.options.some(Boolean)) {
            questions.push(current);
        }

        current = null;
    }

    for (const page of pages) {
        for (const line of page.lines) {
            const text = cleanText(line.text);

            if (!text) continue;

            const detectedYear = detectYearFromLine(text);

            if (detectedYear) {
                finishCurrent();
            }

            /*
             * Detect a question number.
             *
             * Examples:
             * 1. Question
             * 1) Question
             */

            const questionMatch = text.match(
                /^(\d{1,3})\s*[.)]\s*(.*)$/
            );

            /*
             * Detect an option.
             *
             * Examples:
             * A. Option
             * A) Option
             * (A) Option
             */

            const optionMatch = text.match(
                /^\(?([A-D])\)?\s*[.):]\s*(.*)$/i
            );

            if (questionMatch) {
                finishCurrent();

                const year =
                    detectedYear ||
                    fallbackYear ||
                    "";

                current = {
                    number: Number(questionMatch[1]),

                    year,

                    subject: elements.subject.value,

                    question: questionMatch[2] || "",

                    options: ["", "", "", ""],

                    answerIndex: null,

                    explanation: "",

                    topic: "",

                    difficulty: 3,

                    sourcePages: [page.page],

                    imageFile: null,

                    duplicate: false,

                    answerStatus: "unanswered"
                };

                continue;
            }

            if (!current) {
                continue;
            }

            if (optionMatch) {
                const optionIndex =
                    optionMatch[1].toUpperCase().charCodeAt(0) - 65;

                const optionText = cleanText(optionMatch[2]);

                if (optionIndex >= 0 && optionIndex <= 3) {
                    current.options[optionIndex] = optionText;
                }
            } else if (
                current.options.every(option => !option)
            ) {
                current.question += " " + text;
            } else {
                /*
                 * Continuation text is attached to the last
                 * option detected.
                 */

                let lastOptionIndex = -1;

                for (let i = 3; i >= 0; i--) {
                    if (current.options[i]) {
                        lastOptionIndex = i;
                        break;
                    }
                }

                if (lastOptionIndex >= 0) {
                    current.options[lastOptionIndex] +=
                        " " + text;
                } else {
                    current.question += " " + text;
                }
            }

            if (!current.sourcePages.includes(page.page)) {
                current.sourcePages.push(page.page);
            }
        }
    }

    finishCurrent();

    /*
     * Apply subject and default metadata.
     */

    for (const question of questions) {
        question.subject = elements.subject.value;
        question.question = cleanText(question.question);

        question.options = question.options.map(cleanText);

        question.difficulty = 3;
    }

    return questions;
}


/* =========================================================
   DUPLICATE DETECTION
========================================================= */

function fingerprint(question) {
    return [
        question.question,
        ...(question.options || [])
    ]
        .join(" ")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]/g, "");
}


function checkDuplicates() {
    const seen = new Set();

    let duplicates = 0;

    for (const question of extractedQuestions) {
        const key = fingerprint(question);

        question.duplicate = Boolean(
            key && seen.has(key)
        );

        if (question.duplicate) {
            duplicates++;
        }

        if (key) {
            seen.add(key);
        }
    }

    return duplicates;
}


/* =========================================================
   VALIDATION
========================================================= */

function validateRecord(question) {
    if (
        typeof question.question !== "string" ||
        !question.question.trim()
    ) {
        return "Question text is missing.";
    }

    if (
        !Array.isArray(question.options) ||
        question.options.length !== 4 ||
        question.options.some(option =>
            !String(option || "").trim()
        )
    ) {
        return "All four options must be completed.";
    }

    if (
        question.answerIndex !== null &&
        question.answerIndex !== undefined &&
        (
            !Number.isInteger(question.answerIndex) ||
            question.answerIndex < 0 ||
            question.answerIndex > 3
        )
    ) {
        return "The correct answer selection is invalid.";
    }

    if (
        !Number.isInteger(question.difficulty) ||
        question.difficulty < 1 ||
        question.difficulty > 7
    ) {
        return "Difficulty must be between 1 and 7.";
    }

    if (!question.subject) {
        return "Subject is missing.";
    }

    return null;
}


/* =========================================================
   REVIEW INTERFACE
========================================================= */

function createLabel(text) {
    const label = document.createElement("label");
    label.textContent = text;
    return label;
}


function createInput(value, placeholder = "") {
    const input = document.createElement("input");

    input.type = "text";
    input.value = value || "";
    input.placeholder = placeholder;

    return input;
}


function renderQuestions() {
    elements.reviewList.innerHTML = "";

    if (!extractedQuestions.length) {
        elements.reviewList.textContent =
            "No questions found.";

        updateSubmitButton();
        return;
    }

    extractedQuestions.forEach((question, index) => {
        const card = document.createElement("article");

        card.className = "question-card";

        const heading = document.createElement("h3");

        heading.textContent =
            `Question ${question.number || index + 1}`;

        card.appendChild(heading);

        /*
         * Duplicate warning
         */

        if (question.duplicate) {
            const warning = document.createElement("p");

            warning.textContent =
                "Possible duplicate detected in this import. Review before submission.";

            warning.style.color = "#d9534f";

            card.appendChild(warning);
        }

        /*
         * Question text
         */

        const questionLabel = createLabel("Question");

        const questionInput = document.createElement("textarea");

        questionInput.value = question.question;
        questionInput.placeholder = "Question text";
        questionInput.style.width = "100%";
        questionInput.style.minHeight = "90px";

        questionInput.addEventListener("input", () => {
            question.question = questionInput.value;
            updateSubmitButton();
        });

        card.append(questionLabel, questionInput);

        /*
         * Optional image or diagram
         */

        const imageLabel = createLabel(
            "Question image or diagram (optional)"
        );

        const imageInput = document.createElement("input");

        imageInput.type = "file";

        imageInput.accept =
            "image/jpeg,image/png,image/webp,image/gif";

        imageInput.addEventListener("change", () => {
            const file = imageInput.files?.[0];

            if (!file) return;

            if (file.size > MAX_IMAGE_SIZE) {
                showStatus(
                    "Question images must not exceed 5 MB.",
                    true
                );

                imageInput.value = "";
                return;
            }

            question.imageFile = file;

            showStatus(
                `Image selected for question ${question.number}.`
            );
        });

        card.append(imageLabel, imageInput);

        /*
         * Options
         */

        question.options.forEach((option, optionIndex) => {
            const label = createLabel(
                `Option ${String.fromCharCode(65 + optionIndex)}`
            );

            const input = createInput(
                option,
                `Option ${String.fromCharCode(65 + optionIndex)}`
            );

            input.className = "option-input";

            input.addEventListener("input", () => {
                question.options[optionIndex] = input.value;
                updateSubmitButton();
            });

            card.append(label, input);
        });

        /*
         * Metadata
         */

        const metadata = document.createElement("div");

        metadata.className = "question-meta";

        const yearWrapper = document.createElement("div");

        const yearLabel = createLabel("Examination year");

        const yearInput = createInput(
            question.year,
            "e.g. 2015"
        );

        yearInput.addEventListener("input", () => {
            question.year = yearInput.value.trim();
            updateSubmitButton();
        });

        yearWrapper.append(yearLabel, yearInput);

        const topicWrapper = document.createElement("div");

        const topicLabel = createLabel("Topic");

        const topicInput = createInput(
            question.topic,
            "Enter topic"
        );

        topicInput.addEventListener("input", () => {
            question.topic = topicInput.value;
        });

        topicWrapper.append(topicLabel, topicInput);

        const difficultyWrapper = document.createElement("div");

        const difficultyLabel = createLabel("Difficulty");

        const difficultySelect = document.createElement("select");

        for (let level = 1; level <= 7; level++) {
            const option = document.createElement("option");

            option.value = String(level);

            option.textContent = `Star ${level}`;

            difficultySelect.appendChild(option);
        }

        difficultySelect.value = String(question.difficulty || 3);

        difficultySelect.addEventListener("change", () => {
            question.difficulty = Number(difficultySelect.value);
            updateSubmitButton();
        });

        difficultyWrapper.append(
            difficultyLabel,
            difficultySelect
        );

        metadata.append(
            yearWrapper,
            topicWrapper,
            difficultyWrapper
        );

        card.appendChild(metadata);

        /*
         * Explanation
         */

        const explanationLabel = createLabel("Explanation");

        const explanationInput =
            document.createElement("textarea");

        explanationInput.value = question.explanation || "";

        explanationInput.placeholder =
            "Optional explanation";

        explanationInput.style.width = "100%";

        explanationInput.addEventListener("input", () => {
            question.explanation = explanationInput.value;
        });

        card.append(
            explanationLabel,
            explanationInput
        );

        /*
         * Correct answer
         */

        const answerLabel = createLabel("Correct answer");

        const answerSelect = document.createElement("select");

        const unanswered = document.createElement("option");

        unanswered.value = "";
        unanswered.textContent = "Unanswered";

        answerSelect.appendChild(unanswered);

        for (let i = 0; i < 4; i++) {
            const option = document.createElement("option");

            option.value = String(i);

            option.textContent =
                `Option ${String.fromCharCode(65 + i)}`;

            answerSelect.appendChild(option);
        }

        answerSelect.value =
            question.answerIndex == null
                ? ""
                : String(question.answerIndex);

        answerSelect.addEventListener("change", () => {
            question.answerIndex =
                answerSelect.value === ""
                    ? null
                    : Number(answerSelect.value);

            question.answerStatus =
                question.answerIndex == null
                    ? "unanswered"
                    : "provided";

            updateSubmitButton();
        });

        card.append(answerLabel, answerSelect);

        /*
         * Source page information
         */

        const source = document.createElement("p");

        source.textContent =
            `Source PDF page(s): ${
                question.sourcePages?.join(", ") || "Not recorded"
            }`;

        card.appendChild(source);

        /*
         * Remove question
         */

        const removeButton = document.createElement("button");

        removeButton.type = "button";

        removeButton.textContent = "Remove this question";

        removeButton.className = "secondary-button";

        removeButton.addEventListener("click", () => {
            extractedQuestions.splice(index, 1);

            checkDuplicates();

            renderQuestions();

            showStatus(
                "Question removed from the current import."
            );
        });

        card.appendChild(removeButton);

        elements.reviewList.appendChild(card);
    });

    updateSubmitButton();
}


/* =========================================================
   EXTRACT QUESTIONS BUTTON
========================================================= */

elements.extract.addEventListener("click", async () => {
    try {
        if (!isAdmin()) {
            throw new Error("Administrator access required.");
        }

        const file = elements.pdfFile.files?.[0];

        if (!file) {
            throw new Error(
                "Select a question PDF first."
            );
        }

        if (!elements.subject.value) {
            throw new Error("Select a subject first.");
        }

        elements.extract.disabled = true;

        showStatus(
            "Reading the question PDF. Please wait..."
        );

        const result = await extractPDFDocument(file);

        extractionWarnings = [];

        if (result.pagesWithText < result.pageCount) {
            extractionWarnings.push(
                `${result.pageCount - result.pagesWithText} page(s) contained no selectable text.`
            );
        }

        extractedQuestions = parseQuestions(result.pages);

        if (!extractedQuestions.length) {
            throw new Error(
                "No numbered questions were detected. Check whether the PDF contains selectable text and uses a recognisable question format."
            );
        }

        const missingYearCount = extractedQuestions.filter(
            question => !question.year
        ).length;

        if (missingYearCount) {
            extractionWarnings.push(
                `${missingYearCount} question(s) have no detected year. Fill in their years during review.`
            );
        }

        const duplicateCount = checkDuplicates();

        if (duplicateCount) {
            extractionWarnings.push(
                `${duplicateCount} possible duplicate(s) were detected.`
            );
        }

        const incompleteCount = extractedQuestions.filter(
            question => validateRecord(question)
        ).length;

        if (incompleteCount) {
            extractionWarnings.push(
                `${incompleteCount} question(s) need corrections before submission.`
            );
        }

        answerKey = {};

        answerPDFPages = [];

        elements.answerPagesContainer.style.display = "none";

        pdfDerived = true;

        syntheticMode = false;

        elements.rightsConfirmed.checked = false;

        renderQuestions();

        const warningText = extractionWarnings.length
            ? "\n\nWarnings:\n- " + extractionWarnings.join("\n- ")
            : "\n\nNo extraction warnings detected.";

        showStatus(
            `Extraction completed.\n` +
            `Pages processed: ${result.pageCount}\n` +
            `Pages with selectable text: ${result.pagesWithText}\n` +
            `Questions detected: ${extractedQuestions.length}` +
            warningText +
            "\n\nReview every question manually."
        );

    } catch (error) {
        console.error("Question extraction failed:", error);

        showStatus(
            "Extraction failed: " + error.message,
            true
        );

    } finally {
        elements.extract.disabled = !isAdmin();

        updateSubmitButton();
    }
});


/* =========================================================
   SYNTHETIC TEST QUESTIONS
========================================================= */

elements.addSynthetic.addEventListener("click", () => {
    if (!isAdmin()) {
        showStatus(
            "Administrator access required.",
            true
        );

        return;
    }

    extractedQuestions = [
        {
            number: 1,

            year: "TEST",

            subject: "Biology",

            question:
                "Which organelle is primarily responsible for photosynthesis?",

            options: [
                "Mitochondrion",
                "Chloroplast",
                "Ribosome",
                "Nucleus"
            ],

            answerIndex: 1,

            explanation:
                "Chloroplasts contain chlorophyll and are the main sites of photosynthesis.",

            topic: "Cell Biology",

            difficulty: 3,

            sourcePages: [],

            imageFile: null,

            duplicate: false,

            answerStatus: "provided"
        },

        {
            number: 2,

            year: "TEST",

            subject: "Biology",

            question:
                "Which blood cells are primarily responsible for defending the body against infection?",

            options: [
                "Red blood cells",
                "Platelets",
                "White blood cells",
                "Plasma"
            ],

            answerIndex: 2,

            explanation:
                "White blood cells are involved in the body's immune defence.",

            topic: "Transport System",

            difficulty: 3,

            sourcePages: [],

            imageFile: null,

            duplicate: false,

            answerStatus: "provided"
        }
    ];

    answerKey = {};

    answerPDFPages = [];

    pdfDerived = false;

    syntheticMode = true;

    extractionWarnings = [];

    elements.answerPagesContainer.style.display = "none";

    elements.rightsConfirmed.checked = false;

    checkDuplicates();

    renderQuestions();

    showStatus(
        "Two synthetic test questions loaded. You can test the review and submission workflow without using a copyrighted question paper."
    );
});


/* =========================================================
   ANSWER PDF PAGE ASSIGNMENT
========================================================= */

function renderAnswerPages() {
    elements.answerPagesList.innerHTML = "";

    if (!answerPDFPages.length) {
        elements.answerPagesContainer.style.display = "none";
        return;
    }

    answerPDFPages.forEach(page => {
        const wrapper = document.createElement("div");

        wrapper.className = "question-card";

        const heading = document.createElement("h4");

        heading.textContent =
            `Answer PDF — Page ${page.page}`;

        const label = createLabel(
            "Examination year beginning on this page"
        );

        const yearInput = document.createElement("input");

        yearInput.type = "number";

        yearInput.min = "1900";

        yearInput.max = "2099";

        yearInput.placeholder = "e.g. 2023";

        yearInput.value = page.year || "";

        yearInput.addEventListener("change", () => {
            const value = yearInput.value.trim();

            if (value && !validYear(value)) {
                showStatus(
                    "Enter a valid four-digit year.",
                    true
                );

                yearInput.value = page.year || "";

                return;
            }

            page.year = value;
        });

        const preview = document.createElement("p");

        preview.textContent = page.lines
            .map(line => line.text)
            .join(" ")
            .slice(0, 450);

        wrapper.append(
            heading,
            label,
            yearInput,
            preview
        );

        elements.answerPagesList.appendChild(wrapper);
    });

    const applyButton = document.createElement("button");

    applyButton.type = "button";

    applyButton.textContent = "Apply Answer Matches";

    applyButton.className = "primary-button";

    applyButton.addEventListener("click", applyAnswerMatches);

    elements.answerPagesList.appendChild(applyButton);

    elements.answerPagesContainer.style.display = "block";
}


/* =========================================================
   ANSWER KEY PARSING
========================================================= */

function parseAnswerKeyPages(pages) {
    const result = {};

    const format = elements.answerFormat.value || "auto";

    let activeYear = "";

    for (const page of pages) {
        if (page.year) {
            activeYear = page.year;
        }

        for (const line of page.lines) {
            const text = cleanText(line.text);

            /*
             * Support explicit year-number-answer format:
             *
             * 2015 1 A
             * 2015-1-B
             * 2015:1:C
             */

            if (
                format === "auto" ||
                format === "year-number-letter"
            ) {
                const explicitPattern =
                    /\b((?:19|20)\d{2})\s*[-:/ ]\s*(\d{1,3})\s*[-.): ]\s*([A-D])\b/gi;

                let explicitMatch;

                while (
                    (explicitMatch =
                        explicitPattern.exec(text)) !== null
                ) {
                    const year = explicitMatch[1];

                    const number = Number(explicitMatch[2]);

                    const answer =
                        explicitMatch[3].toUpperCase().charCodeAt(0) - 65;

                    result[`${year}:${number}`] = answer;
                }
            }

            /*
             * Support:
             *
             * 1 A
             * 1-A
             * 1. A
             * 1) B
             * 1:B
             */

            if (
                format === "auto" ||
                format === "number-letter"
            ) {
                const pairPattern =
                    /(?:^|[\s,;|])(\d{1,3})\s*[-.):]?\s*([A-D])(?=$|[\s,;|])/gi;

                let pairMatch;

                while (
                    (pairMatch = pairPattern.exec(text)) !== null
                ) {
                    if (!activeYear) continue;

                    const number = Number(pairMatch[1]);

                    const answer =
                        pairMatch[2].toUpperCase().charCodeAt(0) - 65;

                    result[`${activeYear}:${number}`] = answer;
                }
            }
        }
    }

    return result;
}


/* =========================================================
   MATCH ANSWER PDF
========================================================= */

elements.matchAnswers.addEventListener("click", async () => {
    try {
        if (!isAdmin()) {
            throw new Error("Administrator access required.");
        }

        if (!extractedQuestions.length) {
            throw new Error(
                "Extract the question PDF before matching answers."
            );
        }

        const file = elements.answerFile.files?.[0];

        if (!file) {
            throw new Error(
                "Select an answer-key PDF first."
            );
        }

        elements.matchAnswers.disabled = true;

        showStatus(
            "Reading the answer-key PDF..."
        );

        const result = await extractPDFDocument(file);

        answerPDFPages = result.pages.map(page => ({
            page: page.page,
            year: "",
            lines: page.lines
        }));

        renderAnswerPages();

        answerKey = {};

        showStatus(
            `Answer PDF processed.\n` +
            `Pages: ${result.pageCount}\n\n` +
            `Assign the correct examination year to the page where each year's answers begin. The year carries forward to following pages.`
        );

    } catch (error) {
        console.error("Answer PDF extraction failed:", error);

        showStatus(
            "Answer PDF processing failed: " + error.message,
            true
        );

    } finally {
        elements.matchAnswers.disabled = !isAdmin();
    }
});


/* =========================================================
   APPLY ANSWER MATCHES
========================================================= */

function applyAnswerMatches() {
    if (!extractedQuestions.length) {
        showStatus(
            "There are no extracted questions to match.",
            true
        );

        return;
    }

    answerKey = parseAnswerKeyPages(answerPDFPages);

    let matched = 0;

    let unmatched = 0;

    for (const question of extractedQuestions) {
        const year = String(question.year || "").trim();

        if (!year || !question.number) {
            unmatched++;
            continue;
        }

        const key = `${year}:${question.number}`;

        const answer = answerKey[key];

        if (answer !== undefined) {
            question.answerIndex = answer;

            question.answerStatus = "provided";

            matched++;
        } else {
            unmatched++;
        }
    }

    renderQuestions();

    showStatus(
        `Answer matching completed.\n` +
        `Matched: ${matched}\n` +
        `Unmatched: ${unmatched}\n\n` +
        `All matched answers must still be verified manually.`
    );
}


/* =========================================================
   SUBMISSION BUTTON STATE
========================================================= */

function updateSubmitButton() {
    const allValid =
        extractedQuestions.length > 0 &&
        extractedQuestions.every(
            question => validateRecord(question) === null
        );

    const rightsAllowed =
        !pdfDerived ||
        elements.rightsConfirmed.checked;

    elements.submitReviewed.disabled =
        !isAdmin() ||
        !allValid ||
        !rightsAllowed ||
        isSubmitting;
}


elements.rightsConfirmed.addEventListener(
    "change",
    updateSubmitButton
);


/* =========================================================
   SUPABASE QUESTION IMAGE UPLOAD
========================================================= */

async function uploadQuestionImage(file, questionNumber) {
    if (!file) return null;

    if (file.size > MAX_IMAGE_SIZE) {
        throw new Error(
            `Image for question ${questionNumber} exceeds 5 MB.`
        );
    }

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif"
    ];

    if (!allowedTypes.includes(file.type)) {
        throw new Error(
            `Unsupported image format for question ${questionNumber}.`
        );
    }

    if (!isAdmin()) {
        throw new Error(
            "Administrator authentication expired."
        );
    }

    const token = await currentUser.getIdToken();

    const formData = new FormData();

    formData.append("file", file);

    formData.append(
        "questionNumber",
        String(questionNumber)
    );

    const response = await fetch(
        SUPABASE_ASSET_URL,
        {
            method: "POST",

            headers: {
                Authorization: `Bearer ${token}`,

                apikey: SUPABASE_PUBLISHABLE_KEY
            },

            body: formData
        }
    );

    let result;

    try {
        result = await response.json();
    } catch {
        throw new Error(
            "The image service returned an unreadable response."
        );
    }

    if (!response.ok || !result.success) {
        throw new Error(
            result.error ||
            `Image upload failed for question ${questionNumber}.`
        );
    }

    if (!result.bucket || !result.path) {
        throw new Error(
            "Image upload succeeded but the storage location was not returned."
        );
    }

    return {
        bucket: result.bucket,
        path: result.path
    };
}


/* =========================================================
   BUILD PENDING QUESTION RECORD
========================================================= */

function buildPendingRecord(question, image) {
    const hasAnswer =
        question.answerIndex !== null &&
        question.answerIndex !== undefined;

    const explanation = cleanText(question.explanation);

    const now = Date.now();

    return {
        subject: cleanText(question.subject),

        topic: cleanText(question.topic),

        question: cleanText(question.question),

        options: question.options.map(cleanText),

        image: image || null,

        answerIndex: hasAnswer
            ? question.answerIndex
            : null,

        answerStatus: hasAnswer
            ? "provided"
            : "unanswered",

        difficulty: question.difficulty || 3,

        explanation,

        explanationStatus: explanation
            ? "provided"
            : "missing",

        year: cleanText(question.year),

        sourceQuestionNumber: question.number || null,

        sourcePages: Array.isArray(question.sourcePages)
            ? question.sourcePages
            : [],

        sourceType: syntheticMode
            ? "synthetic_test"
            : "pdf_import",

        sourceDetails: syntheticMode
            ? "Synthetic importer workflow test"
            : `PDF import; year/range: ${getYearRangeDescription() || "Not specified"}`,

        verified: false,

        reviewStatus: "pending_review",

        importedAt: now,

        importedBy: currentUser.uid,

        submittedAt: now,

        createdAt: now,

        duplicateWarning: question.duplicate === true
    };
}


/* =========================================================
   SUBMIT TO PENDING REVIEW
========================================================= */

elements.submitReviewed.addEventListener("click", async () => {
    try {
        if (!isAdmin()) {
            throw new Error(
                "Administrator access required."
            );
        }

        if (isSubmitting) {
            return;
        }

        if (
            pdfDerived &&
            !elements.rightsConfirmed.checked
        ) {
            throw new Error(
                "Confirm that you have the necessary rights to submit these PDF-derived questions."
            );
        }

        if (!extractedQuestions.length) {
            throw new Error(
                "There are no questions to submit."
            );
        }

        /*
         * Validate the entire batch before uploading
         * images or writing to Firebase.
         */

        for (
            let index = 0;
            index < extractedQuestions.length;
            index++
        ) {
            const question = extractedQuestions[index];

            const error = validateRecord(question);

            if (error) {
                throw new Error(
                    `Question ${index + 1}: ${error}`
                );
            }
        }

        /*
         * Stop duplicate records in the same batch.
         * The user can remove duplicates from the review cards.
         */

        const duplicates = extractedQuestions.filter(
            question => question.duplicate
        );

        if (duplicates.length) {
            throw new Error(
                `${duplicates.length} possible duplicate question(s) remain. Remove or correct them before submission.`
            );
        }

        isSubmitting = true;

        updateSubmitButton();

        showStatus(
            "Preparing questions for the pending review queue..."
        );

        /*
         * Upload optional images first.
         *
         * Firebase records are written only after all image
         * uploads have succeeded.
         */

        const preparedRecords = [];

        for (
            let index = 0;
            index < extractedQuestions.length;
            index++
        ) {
            const question = extractedQuestions[index];

            showStatus(
                `Preparing question ${index + 1} of ${extractedQuestions.length}...`
            );

            const image = question.imageFile
                ? await uploadQuestionImage(
                    question.imageFile,
                    question.number
                )
                : null;

            preparedRecords.push(
                buildPendingRecord(question, image)
            );
        }

        if (!isAdmin()) {
            throw new Error(
                "Administrator authentication expired before submission."
            );
        }

        /*
         * Generate unique queue IDs.
         */

        const updates = {};

        const submittedIds = [];

        for (const record of preparedRecords) {
            const newRef = push(
                ref(database, "pendingQuestions")
            );

            updates[`pendingQuestions/${newRef.key}`] = record;

            submittedIds.push(newRef.key);
        }

        /*
         * One multi-location update prevents partial
         * question batches caused by individual set() calls.
         */

        showStatus(
            `Saving ${preparedRecords.length} question(s) to pending review...`
        );

        await update(ref(database), updates);

        showStatus(
            `Successfully submitted ${submittedIds.length} question(s) to pending review.\n\n` +
            `They have not been published to the live question bank.`
        );

        extractedQuestions = [];

        answerKey = {};

        answerPDFPages = [];

        extractionWarnings = [];

        pdfDerived = false;

        syntheticMode = false;

        elements.rightsConfirmed.checked = false;

        elements.reviewList.innerHTML = "";

        elements.answerPagesContainer.style.display = "none";

        elements.pdfFile.value = "";

        elements.answerFile.value = "";

    } catch (error) {
        console.error(
            "Past question submission failed:",
            error
        );

        showStatus(
            "Submission failed: " + error.message,
            true
        );

    } finally {
        isSubmitting = false;

        updateSubmitButton();
    }
});


/* =========================================================
   INITIALIZATION
========================================================= */

elements.submitReviewed.disabled = true;

elements.matchAnswers.disabled = true;

elements.extract.disabled = true;

elements.addSynthetic.disabled = true;

updateSubmitButton();
