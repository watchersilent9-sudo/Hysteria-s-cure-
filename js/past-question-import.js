
import { auth, database } from "./firebase-client.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";

import {
    ref,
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
    submitReviewed: document.getElementById("submit-reviewed"),
    answerPagesContainer: document.getElementById("answer-pages-container"),
    answerPagesList: document.getElementById("answer-pages-list")
};

let currentUser = null;
let extractedQuestions = [];
let answerKey = {};
let answerPDFPages = [];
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
        elements.matchAnswers.disabled = true;

        showStatus("Access denied. Administrator login required.");
        return;
    }

    elements.extract.disabled = false;
    elements.addSynthetic.disabled = false;
    elements.matchAnswers.disabled = false;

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

    for (
        let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++
    ) {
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

    return {
        lines,
        pageCount: pdf.numPages
    };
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
        updateSubmitButton();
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
            updateSubmitButton();
        });

        card.appendChild(questionInput);
        // Question image attachment
const imageLabel = document.createElement("label");
imageLabel.textContent = "Question image or diagram (optional)";

const imageInput = document.createElement("input");
imageInput.type = "file";
imageInput.accept = "image/jpeg,image/png,image/webp,image/gif";

imageInput.addEventListener("change", () => {
    const file = imageInput.files[0];

    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
        showStatus("Image must not exceed 5 MB.");
        imageInput.value = "";
        return;
    }

    question.imageFile = file;
    showStatus(`Image selected for question ${question.number}.`);
});

card.append(imageLabel, imageInput);
        question.options.forEach((option, optionIndex) => {
            const input = document.createElement("input");

            input.className = "option-input";
            input.type = "text";
            input.value = option;
            input.placeholder =
                `Option ${String.fromCharCode(65 + optionIndex)}`;

            input.addEventListener("change", () => {
                question.options[optionIndex] = input.value;
                updateSubmitButton();
            });

            card.appendChild(input);
        });

        const metadata = document.createElement("div");
        metadata.className = "question-meta";

        const fields = [
            { label: "Year", key: "year" },
            { label: "Topic", key: "topic" },
            { label: "Explanation", key: "explanation" }
        ];

        fields.forEach(field => {
            const wrapper = document.createElement("div");
            const label = document.createElement("label");
            const input = document.createElement("input");

            label.textContent = field.label;
            input.type = "text";
            input.value = question[field.key] || "";

            input.addEventListener("change", () => {
                question[field.key] = input.value;
                updateSubmitButton();
            });

            wrapper.append(label, input);
            metadata.appendChild(wrapper);
        });

        const answerWrapper = document.createElement("div");
        const answerLabel = document.createElement("label");
        const answerSelect = document.createElement("select");

        answerLabel.textContent = "Correct answer";

        answerSelect.innerHTML = `
            <option value="">Unanswered</option>
            <option value="0">A</option>
            <option value="1">B</option>
            <option value="2">C</option>
            <option value="3">D</option>
        `;

        answerSelect.value =
            question.answerIndex === null ||
            question.answerIndex === undefined
                ? ""
                : String(question.answerIndex);

        answerSelect.addEventListener("change", () => {
            question.answerIndex =
                answerSelect.value === ""
                    ? null
                    : Number(answerSelect.value);

            updateSubmitButton();
        });

        answerWrapper.append(answerLabel, answerSelect);
        metadata.appendChild(answerWrapper);

        const answerStatus = document.createElement("p");

        answerStatus.textContent =
            question.answerIndex === null
                ? "Answer status: Unanswered"
                : "Answer status: Answer provided — verify manually.";

        metadata.appendChild(answerStatus);

        card.appendChild(metadata);
        elements.reviewList.appendChild(card);
    });

    updateSubmitButton();
}

// --------------------------------------------------
// VALIDATION
// --------------------------------------------------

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
        question.options.some(
            option => !String(option || "").trim()
        )
    ) {
        return "All four options must be completed.";
    }

    if (
        question.answerIndex != null &&
        (
            !Number.isInteger(question.answerIndex) ||
            question.answerIndex < 0 ||
            question.answerIndex > 3
        )
    ) {
        return "The selected answer is invalid.";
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

        const result = await extractPDFText(file);

        extractedQuestions = parseQuestions(result.lines);

        extractedQuestions.forEach(question => {
            question.subject = elements.subject.value;
            question.difficulty = 3;
        });

        answerKey = {};
        answerPDFPages = [];

        if (elements.answerPagesContainer) {
            elements.answerPagesContainer.style.display = "none";
        }

        pdfDerived = true;
        syntheticMode = false;

        checkDuplicates();
        renderQuestions();

        showStatus(
            `Extraction complete.\n` +
            `Pages processed: ${result.pageCount}\n` +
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
            duplicate: false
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
            duplicate: false
        }
    ];

    answerKey = {};
    answerPDFPages = [];

    pdfDerived = false;
    syntheticMode = true;

    if (elements.answerPagesContainer) {
        elements.answerPagesContainer.style.display = "none";
    }

    checkDuplicates();
    renderQuestions();

    showStatus("Two synthetic test questions have been loaded.");
});

// --------------------------------------------------
// ANSWER PDF PAGE ASSIGNMENT
// --------------------------------------------------

function renderAnswerPages() {
    if (
        !elements.answerPagesContainer ||
        !elements.answerPagesList
    ) {
        showStatus("Answer-page assignment elements are missing from the HTML.");
        return;
    }

    elements.answerPagesList.innerHTML = "";

    answerPDFPages.forEach(page => {
        const wrapper = document.createElement("div");
        wrapper.className = "question-card";

        const heading = document.createElement("h4");
        heading.textContent = `Answer PDF — Page ${page.page}`;

        const label = document.createElement("label");
        label.textContent =
            "Examination year beginning on this page (leave blank if continuing):";

        const input = document.createElement("input");
        input.type = "number";
        input.min = "1900";
        input.max = "2099";
        input.placeholder = "e.g. 2023";
        input.value = page.year || "";

        input.addEventListener("change", () => {
            const value = input.value.trim();

            if (
                value &&
                (!/^\d{4}$/.test(value) ||
                 Number(value) < 1900 ||
                 Number(value) > 2099)
            ) {
                showStatus("Enter a valid four-digit examination year.");
                input.value = page.year || "";
                return;
            }

            page.year = value;
        });

        const preview = document.createElement("p");
        preview.textContent = page.lines
            .map(line => line.text)
            .join(" ")
            .slice(0, 350);

        wrapper.append(heading, label, input, preview);
        elements.answerPagesList.appendChild(wrapper);
    });
const applyButton = document.createElement("button");

applyButton.type = "button";
applyButton.textContent = "Apply Answer Matches";

applyButton.addEventListener("click", () => {
    applyAnswerMatches();
});

elements.answerPagesList.appendChild(applyButton);

elements.answerPagesContainer.style.display = "block";
}

// --------------------------------------------------
// ANSWER KEY PARSING
// --------------------------------------------------

function parseAnswerKeyPages(pages) {
    const result = {};

    let activeYear = "";

    for (const page of pages) {
        if (page.year) {
            activeYear = page.year;
        }

        if (!activeYear) continue;

        for (const line of page.lines) {
            const text = line.text.trim();

            const pattern =
                /(?:^|\s)(\d{1,3})\s*[-.):]?\s*([A-D])(?=\s|$)/gi;

            let match;

            while ((match = pattern.exec(text)) !== null) {
                const number = Number(match[1]);
                const answer =
                    match[2].toUpperCase().charCodeAt(0) - 65;

                const key = `${activeYear}:${number}`;

                result[key] = answer;
            }
        }
    }

    return result;
}

// --------------------------------------------------
// ANSWER PDF MATCHING
// --------------------------------------------------

elements.matchAnswers.addEventListener("click", async () => {
    try {
        const file = elements.answerFile.files[0];

        if (!file) {
            showStatus("Select an answer-key PDF first.");
            return;
        }

        showStatus("Reading answer PDF...");

        const result = await extractPDFText(file);

        answerPDFPages = [];

        for (let page = 1; page <= result.pageCount; page++) {
            answerPDFPages.push({
                page,
                year: "",
                lines: result.lines.filter(line => line.page === page)
            });
        }

        renderAnswerPages();

        answerKey = {};

        showStatus(
            `Answer PDF processed: ${result.pageCount} pages.\n` +
            `Assign the examination year on the page where each new year's answers begin.\n` +
            `The year will carry forward to following pages.`
        );

    } catch (error) {
        console.error(error);
        showStatus("Answer PDF processing failed: " + error.message);
    }
});

// --------------------------------------------------
// APPLY ANSWERS
// --------------------------------------------------

function applyAnswerMatches() {
    answerKey = parseAnswerKeyPages(answerPDFPages);

    let matched = 0;
    let unmatched = 0;

    extractedQuestions.forEach(question => {
        const year = String(question.year || "").trim();

        if (!year || !question.number) {
            unmatched++;
            return;
        }

        const key = `${year}:${question.number}`;
        const answer = answerKey[key];

        if (answer !== undefined) {
            question.answerIndex = answer;
            matched++;
        } else {
            unmatched++;
        }
    });

    renderQuestions();

    showStatus(
        `Answer matching complete.\n` +
        `Matched: ${matched}\n` +
        `Unmatched: ${unmatched}\n\n` +
        `Every matched answer must still be checked manually.`
    );
}

// --------------------------------------------------
// SUBMISSION BUTTON STATE
// --------------------------------------------------

function updateSubmitButton() {
    const allValid =
        extractedQuestions.length > 0 &&
        extractedQuestions.every(
            question => validateRecord(question) === null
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
// SUPABASE QUESTION IMAGE UPLOAD
// --------------------------------------------------

async function uploadQuestionImage(file, questionNumber) {
    if (!file) return null;

    const token = await currentUser.getIdToken();

    const formData = new FormData();
    formData.append("file", file);
    formData.append("questionNumber", String(questionNumber));

    const response = await fetch(
        "https://iltnklpuyifvnojiqrkh.supabase.co/functions/v1/manage-question-assets",
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                apikey: "sb_publishable_wMSMx1WpGWn7Tk0zBUDAhg_Jlj8RWDO"
            },
            body: formData
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(
            result.error || "Question image upload failed."
        );
    }

    return {
        bucket: result.bucket,
        path: result.path
    };
}
// --------------------------------------------------
// SUBMIT TO PENDING REVIEW
// --------------------------------------------------

elements.submitReviewed.addEventListener("click", async () => {
    try {
        if (!currentUser || currentUser.uid !== ADMIN_UID) {
            throw new Error("Administrator access required.");
        }

        if (
            pdfDerived &&
            !elements.rightsConfirmed.checked
        ) {
            throw new Error(
                "Confirm that you have permission to submit these questions."
            );
        }

        if (!extractedQuestions.length) {
            throw new Error("There are no questions to submit.");
        }

        for (
            let index = 0;
            index < extractedQuestions.length;
            index++
        ) {
            const error = validateRecord(extractedQuestions[index]);

            if (error) {
                throw new Error(
                    `Question ${index + 1}: ${error}`
                );
            }
        }

        elements.submitReviewed.disabled = true;

        showStatus("Submitting questions to the review queue...");

        const queueRef = ref(database, "pendingQuestions");

        const submitted = [];

        for (const question of extractedQuestions) {
            const newQuestionRef = push(queueRef);

            const explanation =
                (question.explanation || "").trim();

            const hasAnswer =
                question.answerIndex !== null &&
                question.answerIndex !== undefined;
            
            const image = question.imageFile
          ? await uploadQuestionImage(
            question.imageFile,
            question.number
           )
           : null;
             
            const record = {
                subject:
                    question.subject ||
                    elements.subject.value ||
                    "Biology",

                topic: question.topic || "",

                question: question.question.trim(),

                options: question.options.map(
                    option => option.trim()
                ),
                 image,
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
        answerKey = {};
        answerPDFPages = [];

        elements.reviewList.innerHTML = "";

        if (elements.answerPagesContainer) {
            elements.answerPagesContainer.style.display = "none";
        }

    } catch (error) {
        console.error(error);

        showStatus("Submission failed: " + error.message);

    } finally {
        updateSubmitButton();
    }
});

// --------------------------------------------------
// FINAL INITIALIZATION
// --------------------------------------------------

updateSubmitButton();
