
import { auth, database } from "./firebase-client.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";

import {
    ref,
    get,
    push,
    set
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-database.js";

import * as pdfjsLib from
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

const ADMIN_UID = "RtaLjBtKSUgRnWB7ag06CLRCStM2";

const elements = {
    pdfFile: document.getElementById("pdf-file"),
    answerFile: document.getElementById("answer-file"),
    subject: document.getElementById("subject"),
    yearRange: document.getElementById("year-range"),
    extract: document.getElementById("extract"),
    addSynthetic: document.getElementById("add-synthetic"),
    status: document.getElementById("status"),
    answerText: document.getElementById("answer-text"),
    answerFormat: document.getElementById("answer-format"),
    matchAnswers: document.getElementById("match-answers"),
    rightsConfirmed: document.getElementById("rights-confirmed"),
    reviewList: document.getElementById("review-list"),
    submitReviewed: document.getElementById("submit-reviewed")
};

let currentUser = null;
let extractedQuestions = [];
let answerKey = {};
let pdfDerived = false;
let syntheticMode = false;

// --------------------------------------------------
// STATUS
// --------------------------------------------------

function showStatus(message) {
    elements.status.textContent = message;
}

// --------------------------------------------------
// ADMIN AUTHENTICATION
// --------------------------------------------------

onAuthStateChanged(auth, user => {
    currentUser = user;

    if (!user || user.uid !== ADMIN_UID) {
        elements.extract.disabled = true;
        elements.addSynthetic.disabled = true;
        elements.submitReviewed.disabled = true;

        showStatus("Access denied. Administrator login required.");
        return;
    }

    elements.extract.disabled = false;
    elements.addSynthetic.disabled = false;

    showStatus("Administrator verified. Ready to import questions.");
});

// --------------------------------------------------
// PDF TEXT EXTRACTION
// --------------------------------------------------

async function extractPDFText(file) {
    if (!file || file.type !== "application/pdf") {
        throw new Error("Please select a valid PDF file.");
    }

    const buffer = await file.arrayBuffer();

    const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(buffer)
    }).promise;

    const lines = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();

        const pageLines = {};

        for (const item of content.items) {
            if (!item.str || !item.str.trim()) continue;

            const y = Math.round(item.transform[5]);

            if (!pageLines[y]) {
                pageLines[y] = [];
            }

            pageLines[y].push(item.str.trim());
        }

        const sortedY = Object.keys(pageLines)
            .map(Number)
            .sort((a, b) => b - a);

        for (const y of sortedY) {
            lines.push({
                text: pageLines[y].join(" ").trim(),
                page: pageNumber
            });
        }
    }

    return lines;
}

// --------------------------------------------------
// QUESTION PARSING
// --------------------------------------------------

function parseQuestions(lines) {
    const questions = [];

    let current = null;
    let activeYear = "";

    const questionPattern = /^(\d{1,3})[.)]\s*(.*)$/;
    const optionPattern = /^([A-D])[.)]\s*(.*)$/i;

    for (const line of lines) {
        const text = line.text.trim();

        const yearMatch = text.match(/\b(19|20)\d{2}\b/);

        if (
            yearMatch &&
            /JAMB|UTME|YEAR|QUESTIONS|PAPER/i.test(text)
        ) {
            activeYear = yearMatch[0];
        }

        const qMatch = text.match(questionPattern);
        const optionMatch = text.match(optionPattern);

        if (qMatch) {
            if (current) questions.push(current);

            current = {
                number: Number(qMatch[1]),
                year: activeYear,
                question: qMatch[2],
                options: ["", "", "", ""],
                answerIndex: null,
                explanation: "",
                topic: "",
                difficulty: 3,
                sourcePages: [line.page]
            };

            continue;
        }

        if (!current) continue;

        if (optionMatch) {
            const index =
                optionMatch[1].toUpperCase().charCodeAt(0) - 65;

            current.options[index] = optionMatch[2];
        } else if (current.options.every(option => !option)) {
            current.question += " " + text;
        } else {
            const lastOption = current.options
                .map((option, index) => ({ option, index }))
                .filter(item => item.option)
                .pop();

            if (lastOption) {
                current.options[lastOption.index] += " " + text;
            }
        }

        if (!current.sourcePages.includes(line.page)) {
            current.sourcePages.push(line.page);
        }
    }

    if (current) questions.push(current);

    return questions;
}

// --------------------------------------------------
// RENDER QUESTIONS
// --------------------------------------------------

function renderQuestions() {
    elements.reviewList.innerHTML = "";

    if (!extractedQuestions.length) {
        elements.reviewList.textContent = "No questions found.";
        return;
    }

    extractedQuestions.forEach((question, index) => {
        const card = document.createElement("div");
        card.className = "question-card";

        const heading = document.createElement("h3");
        heading.textContent =
            `Question ${question.number || index + 1}`;

        card.appendChild(heading);

        const questionInput = document.createElement("textarea");
        questionInput.value = question.question;
        questionInput.placeholder = "Question text";

        questionInput.addEventListener("change", () => {
            question.question = questionInput.value;
        });

        card.appendChild(questionInput);

        question.options.forEach((option, optionIndex) => {
            const input = document.createElement("input");

            input.className = "option-input";
            input.type = "text";
            input.value = option;
            input.placeholder = `Option ${String.fromCharCode(65 + optionIndex)}`;

            input.addEventListener("change", () => {
                question.options[optionIndex] = input.value;
            });

            card.appendChild(input);
        });

        const metadata = document.createElement("div");
        metadata.className = "question-meta";

        const fields = [
            {
                label: "Year",
                key: "year",
                type: "text"
            },
            {
                label: "Topic",
                key: "topic",
                type: "text"
            },
            {
                label: "Explanation",
                key: "explanation",
                type: "text"
            }
        ];

        fields.forEach(field => {
            const wrapper = document.createElement("div");
            const label = document.createElement("label");
            const input = document.createElement("input");

            label.textContent = field.label;
            input.type = field.type;
            input.value = question[field.key] || "";

            input.addEventListener("change", () => {
                question[field.key] = input.value;
            });

            wrapper.append(label, input);
            metadata.appendChild(wrapper);
        });

        const answerWrapper = document.createElement("div");
        const answerLabel = document.createElement("label");
        const answerSelect = document.createElement("select");

        answerLabel.textContent = "Correct answer";

        answerSelect.innerHTML = `
            <option value="">Select answer</option>
            <option value="0">A</option>
            <option value="1">B</option>
            <option value="2">C</option>
            <option value="3">D</option>
        `;

        answerSelect.value =
            question.answerIndex === null
                ? ""
                : String(question.answerIndex);

        answerSelect.addEventListener("change", () => {
            question.answerIndex =
                answerSelect.value === ""
                    ? null
                    : Number(answerSelect.value);
        });

        answerWrapper.append(answerLabel, answerSelect);
        metadata.appendChild(answerWrapper);

        card.appendChild(metadata);
        elements.reviewList.appendChild(card);
    });

    updateSubmitButton();
}

// --------------------------------------------------
// VALIDATION
// --------------------------------------------------

function validateRecord(question) {
    if (!question.question.trim()) {
        return "Question text is missing.";
    }

    if (
        question.options.length !== 4 ||
        question.options.some(option => !option.trim())
    ) {
        return "All four options must be completed.";
    }

    if (
        !Number.isInteger(question.answerIndex) ||
        question.answerIndex < 0 ||
        question.answerIndex > 3
    ) {
        return "Select a valid correct answer.";
    }

    if (!question.explanation.trim()) {
        return "An explanation is required.";
    }

    if (
        !Number.isInteger(question.difficulty) ||
        question.difficulty < 1 ||
        question.difficulty > 7
    ) {
        return "Difficulty must be between 1 and 7.";
    }

    return null;
}

// --------------------------------------------------
// DUPLICATE DETECTION
// --------------------------------------------------

function fingerprint(question) {
    return [
        question.question,
        ...question.options
    ]
        .join(" ")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
}

function checkDuplicates() {
    const seen = new Set();

    extractedQuestions.forEach(question => {
        const key = fingerprint(question);

        question.duplicate = seen.has(key);

        seen.add(key);
    });
}

// --------------------------------------------------
// EXTRACT BUTTON
// --------------------------------------------------

elements.extract.addEventListener("click", async () => {
    try {
        const file = elements.pdfFile.files[0];

        if (!file) {
            showStatus("Select a question PDF first.");
            return;
        }

        if (!elements.subject.value) {
            showStatus("Select a subject first.");
            return;
        }

        elements.extract.disabled = true;
        showStatus("Extracting PDF text. Please wait...");

        const lines = await extractPDFText(file);

        extractedQuestions = parseQuestions(lines);

        extractedQuestions.forEach(question => {
            question.subject = elements.subject.value;
            question.difficulty = 3;
        });

        pdfDerived = true;
        syntheticMode = false;

        checkDuplicates();
        renderQuestions();

        showStatus(
            `Extraction complete.\n` +
            `Pages processed: ${new Set(lines.map(line => line.page)).size}\n` +
            `Questions detected: ${extractedQuestions.length}\n\n` +
            `Please review every question manually.`
        );

    } catch (error) {
        console.error(error);
        showStatus("Extraction failed: " + error.message);

    } finally {
        elements.extract.disabled = false;
    }
});

// --------------------------------------------------
// SYNTHETIC TEST QUESTIONS
// --------------------------------------------------

elements.addSynthetic.addEventListener("click", () => {
    extractedQuestions = [
        {
            number: 1,
            year: "TEST",
            subject: "Biology",
            question: "Which organelle is primarily responsible for photosynthesis?",
            options: [
                "Mitochondrion",
                "Chloroplast",
                "Ribosome",
                "Nucleus"
            ],
            answerIndex: 1,
            explanation: "Chloroplasts contain chlorophyll and are the main sites of photosynthesis.",
            topic: "Cell Biology",
            difficulty: 3,
            sourcePages: [],
            duplicate: false
        },
        {
            number: 2,
            year: "TEST",
            subject: "Biology",
            question: "Which blood cells are primarily responsible for defending the body against infection?",
            options: [
                "Red blood cells",
                "Platelets",
                "White blood cells",
                "Plasma"
            ],
            answerIndex: 2,
            explanation: "White blood cells are involved in the body's immune defence.",
            topic: "Transport System",
            difficulty: 3,
            sourcePages: [],
            duplicate: false
        }
    ];

    pdfDerived = false;
    syntheticMode = true;

    renderQuestions();
    showStatus("Two synthetic test questions have been loaded.");
});

// --------------------------------------------------
// ANSWER KEY MATCHING
// --------------------------------------------------

function parseAnswerKey(text) {
    const result = {};

    const pattern = /(\d{1,3})\s*[-.):]?\s*([A-D])/gi;

    let match;

    while ((match = pattern.exec(text)) !== null) {
        result[Number(match[1])] =
            match[2].toUpperCase().charCodeAt(0) - 65;
    }

    return result;
}

elements.matchAnswers.addEventListener("click", async () => {
    try {
        const file = elements.answerFile.files[0];

        if (!file) {
            showStatus("Select an answer-key PDF first.");
            return;
        }

        showStatus("Reading answer key...");

        const lines = await extractPDFText(file);
        answerKey = parseAnswerKey(
            lines.map(line => line.text).join("\n")
        );

        let matched = 0;

        extractedQuestions.forEach(question => {
            const answer = answerKey[question.number];

            if (answer !== undefined) {
                question.answerIndex = answer;
                matched++;
            }
        });

        renderQuestions();

        showStatus(
            `Answer matching complete.\n` +
            `Possible matches: ${matched}\n` +
            `Please verify every answer manually.`
        );

    } catch (error) {
        console.error(error);
        showStatus("Answer matching failed: " + error.message);
    }
});

// --------------------------------------------------
// SUBMISSION BUTTON STATE
// --------------------------------------------------

function updateSubmitButton() {
    const allValid = extractedQuestions.length > 0 &&
        extractedQuestions.every(question =>
            validateRecord(question) === null
        );

    elements.submitReviewed.disabled =
        !currentUser ||
        currentUser.uid !== ADMIN_UID ||
        !allValid ||
        (pdfDerived && !elements.rightsConfirmed.checked);
}

elements.rightsConfirmed.addEventListener(
    "change",
    updateSubmitButton
);

// --------------------------------------------------
// SUBMIT TO PENDING REVIEW
// --------------------------------------------------

elements.submitReviewed.addEventListener("click", async () => {
    try {
        if (!currentUser || currentUser.uid !== ADMIN_UID) {
            throw new Error("Administrator access required.");
        }

        if (pdfDerived && !elements.rightsConfirmed.checked) {
            throw new Error("Confirm that you have permission to submit these questions.");
        }

        if (!extractedQuestions.length) {
            throw new Error("There are no questions to submit.");
        }

        for (let index = 0; index < extractedQuestions.length; index++) {
            const error = validateRecord(extractedQuestions[index]);

            if (error) {
                throw new Error(`Question ${index + 1}: ${error}`);
            }
        }

        elements.submitReviewed.disabled = true;
        showStatus("Submitting questions to the review queue...");

        const queueRef = ref(database, "pendingQuestions");

        const submitted = [];

        for (const question of extractedQuestions) {
            const newQuestionRef = push(queueRef);

            const record = {
                subject: question.subject || elements.subject.value || "Biology",
                topic: question.topic,
                question: question.question.trim(),
                options: question.options.map(option => option.trim()),
                answerIndex: question.answerIndex,
                difficulty: question.difficulty || 3,
                explanation: question.explanation.trim(),
                year: question.year || "",
                sourcePages: question.sourcePages || [],
                verified: false,
                reviewStatus: "pending_review",
                importedAt: Date.now(),
                importedBy: currentUser.uid,
                sourceType: syntheticMode
                    ? "synthetic_test"
                    : "pdf_import"
            };

            await set(newQuestionRef, record);

            submitted.push(newQuestionRef.key);
        }

        showStatus(
            `Successfully submitted ${submitted.length} questions to pending review.`
        );

        extractedQuestions = [];
        renderQuestions();

    } catch (error) {
        console.error(error);
        showStatus("Submission failed: " + error.message);

    } finally {
        updateSubmitButton();
    }
});
