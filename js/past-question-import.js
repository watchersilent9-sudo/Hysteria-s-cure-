
/*
 * Hysteria's Cure — Past Question PDF Importer
 * Full replacement
 *
 * Features:
 * - Separate question and answer-key PDFs
 * - Question extraction with original numbering and page tracking
 * - Image-object detection and diagram cropping
 * - Manual image upload
 * - Answer matching by year + question number
 * - Manual answer protection
 * - Duplicate detection
 * - Validation and Firebase pending-review submission
 *
 * IMPORTANT:
 * This file submits ONLY to pendingQuestions.
 * It does not publish directly to questionBank.
 */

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

// ==================================================
// CONFIGURATION
// ==================================================

const ADMIN_UID = "RtaLjBtKSUgRnWB7ag06CLRCStM2";

const SUPABASE_FUNCTION =
    "https://iltnklpuyifvnojiqrkh.supabase.co/functions/v1/manage-question-assets";

const SUPABASE_KEY =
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

    answerText: document.getElementById("answer-text"),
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

let currentUser = null;

let extractedQuestions = [];
let answerKey = {};
let answerPDFPages = [];

let pdfDerived = false;
let syntheticMode = false;
let isSubmitting = false;

let questionPDF = null;
let questionPDFPages = [];


// ==================================================
// BASIC HELPERS
// ==================================================

function showStatus(message) {
    if (elements.status) {
        elements.status.textContent = message;
    }
}

function normaliseText(value) {
    return String(value || "")
        .replace(/\s+/g, " ")
        .trim();
}

function escapeHTML(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        })[character]
    );
}

function getYearFallback() {
    const value = String(
        elements.yearRange?.value || ""
    );

    const match = value.match(/\b(?:19|20)\d{2}\b/);

    return match ? match[0] : "";
}

function getAnswerLetter(index) {
    if (!Number.isInteger(index) || index < 0 || index > 3) {
        return "";
    }

    return String.fromCharCode(65 + index);
}

function getAnswerIndex(letter) {
    if (!letter) return null;

    const index =
        String(letter).toUpperCase().charCodeAt(0) - 65;

    return index >= 0 && index <= 3 ? index : null;
}


// ==================================================
// SUBMISSION BUTTON STATE
// ==================================================

function updateSubmitButton() {
    if (!elements.submitReviewed) return;

    const authorised =
        Boolean(currentUser && currentUser.uid === ADMIN_UID);

    const allValid =
        extractedQuestions.length > 0 &&
        extractedQuestions.every(
            question => validateRecord(question) === null
        );

    const rightsAccepted =
        !pdfDerived ||
        Boolean(elements.rightsConfirmed?.checked);

    elements.submitReviewed.disabled =
        !authorised ||
        !allValid ||
        !rightsAccepted ||
        isSubmitting;

    // Keep a visible indication of the button's state.
    elements.submitReviewed.setAttribute(
        "aria-disabled",
        String(elements.submitReviewed.disabled)
    );
}


// ==================================================
// ADMIN AUTHENTICATION
// ==================================================

onAuthStateChanged(auth, user => {
    currentUser = user;

    const authorised =
        Boolean(user && user.uid === ADMIN_UID);

    elements.extract.disabled = !authorised;
    elements.addSynthetic.disabled = !authorised;
    elements.matchAnswers.disabled = !authorised;

    // Recalculate instead of permanently enabling/disabling
    // the submit button based on authentication alone.
    updateSubmitButton();

    if (!authorised) {
        showStatus(
            "Access denied. Administrator login required."
        );

        return;
    }

    showStatus(
        "Administrator verified. Ready to import questions."
    );
});


// ==================================================
// PDF IMAGE DETECTION
// ==================================================

function multiplyMatrices(a, b) {
    return [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],

        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],

        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5]
    ];
}

function transformPoint(matrix, x, y) {
    return [
        matrix[0] * x + matrix[2] * y + matrix[4],
        matrix[1] * x + matrix[3] * y + matrix[5]
    ];
}

function getPageImageBounds(operatorList, viewport) {
    const OPS = pdfjsLib.OPS;

    const stack = [];

    let matrix = [1, 0, 0, 1, 0, 0];

    const images = [];

    const imageOperations = new Set([
        OPS.paintImageXObject,
        OPS.paintInlineImageXObject,
        OPS.paintImageMaskXObject,
        OPS.paintJpegXObject
    ]);

    for (
        let index = 0;
        index < operatorList.fnArray.length;
        index++
    ) {
        const operation = operatorList.fnArray[index];
        const args = operatorList.argsArray[index] || [];

        if (operation === OPS.save) {
            stack.push([...matrix]);
            continue;
        }

        if (operation === OPS.restore) {
            if (stack.length) {
                matrix = stack.pop();
            }

            continue;
        }

        if (operation === OPS.transform) {
            if (args.length >= 6) {
                matrix = multiplyMatrices(
                    matrix,
                    args.slice(0, 6)
                );
            }

            continue;
        }

        if (!imageOperations.has(operation)) {
            continue;
        }

        const corners = [
            transformPoint(matrix, 0, 0),
            transformPoint(matrix, 1, 0),
            transformPoint(matrix, 0, 1),
            transformPoint(matrix, 1, 1)
        ];

        const viewportPoints = corners.map(point =>
            viewport.convertToViewportPoint(
                point[0],
                point[1]
            )
        );

        const xs = viewportPoints.map(point => point[0]);
        const ys = viewportPoints.map(point => point[1]);

        const left = Math.min(...xs);
        const right = Math.max(...xs);

        const top = Math.min(...ys);
        const bottom = Math.max(...ys);

        const width = right - left;
        const height = bottom - top;

        const area = width * height;

        if (
            width < 30 ||
            height < 25 ||
            area < 1200
        ) {
            continue;
        }

        if (
            width > viewport.width * 0.90 ||
            height > viewport.height * 0.75
        ) {
            continue;
        }

        images.push({
            left,
            right,
            top,
            bottom,
            width,
            height,
            centerY: (top + bottom) / 2,
            area
        });
    }

    return images;
}


// ==================================================
// PDF TEXT EXTRACTION
// ==================================================

async function extractPDFText(file, includeImages = false) {
    if (
        !file ||
        (
            file.type !== "application/pdf" &&
            !file.name.toLowerCase().endsWith(".pdf")
        )
    ) {
        throw new Error("Please select a valid PDF file.");
    }

    const buffer = await file.arrayBuffer();

    const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(buffer)
    }).promise;

    const lines = [];
    const pages = [];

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

        const pageLines = {};

        for (const item of content.items) {
            if (!item.str || !item.str.trim()) continue;

            const y = Math.round(item.transform[5]);

            if (!pageLines[y]) {
                pageLines[y] = [];
            }

            pageLines[y].push({
                text: item.str.trim(),
                x: item.transform[4]
            });
        }

        const sortedY = Object.keys(pageLines)
            .map(Number)
            .sort((a, b) => b - a);

        const currentPageLines = [];

        for (const y of sortedY) {
            const items = pageLines[y].sort(
                (a, b) => a.x - b.x
            );

            const line = {
                text: items
                    .map(item => item.text)
                    .join(" ")
                    .trim(),

                page: pageNumber,
                y
            };

            lines.push(line);
            currentPageLines.push(line);
        }

        let imageBounds = [];

        if (includeImages) {
            try {
                const operatorList =
                    await page.getOperatorList();

                imageBounds = getPageImageBounds(
                    operatorList,
                    viewport
                );
            } catch (error) {
                console.warn(
                    `Image detection failed on page ${pageNumber}`,
                    error
                );
            }
        }

        pages.push({
            page: pageNumber,
            width: viewport.width,
            height: viewport.height,
            lines: currentPageLines,
            imageBounds
        });
    }

    return {
        lines,
        pages,
        pageCount: pdf.numPages,
        pdf
    };
}


// ==================================================
// QUESTION PARSING
// ==================================================

function parseQuestions(lines) {
    const questions = [];

    let current = null;
    let activeYear = getYearFallback();

    const questionPattern =
        /^(\d{1,3})[.)]\s*(.*)$/;

    const optionPattern =
        /^([A-D])[.)]\s*(.*)$/i;

    const ignoredPattern =
        /^(page\s+\d+|instructions?\b|answer\s+key\b|answers?\s*:)/i;

    for (const line of lines) {
        const text = normaliseText(line.text);

        if (!text) continue;

        const yearMatch = text.match(
            /\b(19|20)\d{2}\b/
        );

        if (
            yearMatch &&
            /JAMB|UTME|YEAR|QUESTIONS|PAPER/i.test(text)
        ) {
            activeYear = yearMatch[0];
        }

        if (ignoredPattern.test(text)) {
            continue;
        }

        const qMatch = text.match(questionPattern);

        const optionMatch = text.match(optionPattern);

        if (qMatch) {
            const number = Number(qMatch[1]);

            const remaining = qMatch[2];

            if (
                /^\s*[A-D]\b/i.test(remaining) &&
                /\b\d{1,3}\s*[-.):]?\s*[A-D]\b/i.test(remaining)
            ) {
                continue;
            }

            if (current) {
                questions.push(current);
            }

            current = {
                number,
                year: activeYear,

                question: qMatch[2] || "",

                options: ["", "", "", ""],

                answerIndex: null,
                answerSource: "",
                answerMatch: null,

                explanation: "",
                topic: "",

                difficulty: 3,

                sourcePages: [line.page],

                sourcePositions: [{
                    page: line.page,
                    y: line.y
                }],

                imageFile: null,
                imagePreview: "",
                imageDetected: false,
                imageConfirmed: false,

                duplicate: false
            };

            continue;
        }

        if (!current) continue;

        if (!current.sourcePositions?.some(
            position => position.page === line.page
        )) {
            current.sourcePositions.push({
                page: line.page,
                y: line.y
            });
        }

        if (optionMatch) {
            const index =
                optionMatch[1].toUpperCase().charCodeAt(0) - 65;

            current.options[index] = optionMatch[2];

        } else if (
            current.options.every(option => !option)
        ) {
            current.question += " " + text;

        } else {
            const lastOption = current.options
                .map((option, index) => ({
                    option,
                    index
                }))
                .filter(item => item.option)
                .pop();

            if (lastOption) {
                current.options[lastOption.index] +=
                    " " + text;
            }
        }

        if (!current.sourcePages.includes(line.page)) {
            current.sourcePages.push(line.page);
        }
    }

    if (current) {
        questions.push(current);
    }

    return questions;
}


// ==================================================
// QUESTION IMAGE CROPPING
// ==================================================

async function createQuestionRegionImage(
    pdf,
    pageNumber,
    bounds,
    questionNumber
) {
    const page = await pdf.getPage(pageNumber);

    const scale = 2;

    const viewport = page.getViewport({
        scale
    });

    const canvas = document.createElement("canvas");

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const context = canvas.getContext("2d");

    await page.render({
        canvasContext: context,
        viewport
    }).promise;

    const padding = 12;

    const left = Math.max(
        0,
        Math.floor(bounds.left * scale - padding)
    );

    const top = Math.max(
        0,
        Math.floor(bounds.top * scale - padding)
    );

    const right = Math.min(
        canvas.width,
        Math.ceil(bounds.right * scale + padding)
    );

    const bottom = Math.min(
        canvas.height,
        Math.ceil(bounds.bottom * scale + padding)
    );

    const width = right - left;
    const height = bottom - top;

    if (width <= 0 || height <= 0) {
        throw new Error("Invalid diagram crop area.");
    }

    const croppedCanvas = document.createElement("canvas");

    croppedCanvas.width = width;
    croppedCanvas.height = height;

    const croppedContext =
        croppedCanvas.getContext("2d");

    croppedContext.drawImage(
        canvas,
        left,
        top,
        width,
        height,
        0,
        0,
        width,
        height
    );

    const blob = await new Promise(resolve => {
        croppedCanvas.toBlob(
            resolve,
            "image/png"
        );
    });

    if (!blob) {
        throw new Error("Could not create diagram image.");
    }

    if (blob.size > MAX_IMAGE_SIZE) {
        throw new Error(
            "Detected image is larger than 5 MB."
        );
    }

    return new File(
        [blob],
        `question-${questionNumber}-diagram.png`,
        {
            type: "image/png"
        }
    );
}


// ==================================================
// AUTOMATIC IMAGE ATTACHMENT
// ==================================================

async function detectAndCaptureQuestionImages(pdf, pages) {
    let detected = 0;
    let captured = 0;
    let failed = 0;

    for (let index = 0; index < extractedQuestions.length; index++) {
        const question = extractedQuestions[index];

        if (!question.sourcePositions?.length) {
            continue;
        }

        let candidates = [];

        for (const position of question.sourcePositions) {
            const pageData = pages.find(
                page => page.page === position.page
            );

            if (!pageData || !pageData.imageBounds?.length) {
                continue;
            }

            const nextPosition =
                question.sourcePositions.find(
                    item =>
                        item.page === position.page &&
                        item.y < position.y
                );

            const upperLimit = position.y;
            const lowerLimit = nextPosition
                ? nextPosition.y
                : 0;

            const pageCandidates =
                pageData.imageBounds.filter(image => {
                    const centreY = image.centerY;

                    const approximateTextY =
                        pageData.height - centreY;

                    return (
                        approximateTextY <= upperLimit + 20 &&
                        approximateTextY >= lowerLimit - 20
                    );
                });

            candidates.push(
                ...pageCandidates.map(image => ({
                    ...image,
                    page: position.page
                }))
            );
        }

        if (!candidates.length) {
            continue;
        }

        detected++;

        candidates.sort(
            (a, b) => b.area - a.area
        );

        const selected = candidates[0];

        try {
            const imageFile =
                await createQuestionRegionImage(
                    pdf,
                    selected.page,
                    selected,
                    question.number
                );

            question.imageFile = imageFile;
            question.imageDetected = true;
            question.imageConfirmed = false;

            question.imagePreview =
                URL.createObjectURL(imageFile);

            captured++;

        } catch (error) {
            console.warn(
                `Image capture failed for question ${question.number}`,
                error
            );

            failed++;
        }
    }

    return {
        detected,
        captured,
        failed
    };
}


// ==================================================
// ANSWER KEY PARSING
// ==================================================

function parseAnswerKeyPages(pages) {
    const result = {};
    const duplicates = [];

    let activeYear = "";

    for (const page of pages) {
        if (page.year) {
            activeYear = String(page.year).trim();
        }

        if (!activeYear) continue;

        for (const line of page.lines) {
            const text = normaliseText(line.text);

            const yearMatch = text.match(
                /\b(?:19|20)\d{2}\b/
            );

            if (
                elements.answerFormat?.value === "year-number-letter" &&
                yearMatch
            ) {
                activeYear = yearMatch[0];
            }

            const pattern =
                /(?:^|[\s,;|])(\d{1,3})\s*[-.):]?\s*([A-D])(?=$|[\s,;|])/gi;

            let match;

            while ((match = pattern.exec(text)) !== null) {
                const number = Number(match[1]);

                const answer = getAnswerIndex(match[2]);

                if (
                    !Number.isInteger(number) ||
                    number < 1 ||
                    answer === null
                ) {
                    continue;
                }

                const key = `${activeYear}:${number}`;

                if (result[key] !== undefined) {
                    duplicates.push(key);
                    continue;
                }

                result[key] = answer;
            }
        }
    }

    return {
        answers: result,
        duplicates
    };
}


// ==================================================
// ANSWER MATCHING
// ==================================================

function applyAnswerMatches() {
    const parsed = parseAnswerKeyPages(answerPDFPages);

    answerKey = parsed.answers;

    let matched = 0;
    let changed = 0;
    let unchanged = 0;
    let unmatched = 0;
    let protectedAnswers = 0;

    extractedQuestions.forEach(question => {
        const year = String(question.year || "").trim();

        if (!year || !question.number) {
            question.answerMatch = {
                status: "unmatched"
            };

            unmatched++;
            return;
        }

        const key = `${year}:${question.number}`;

        const answer = answerKey[key];

        if (answer === undefined) {
            question.answerMatch = {
                status: "unmatched"
            };

            unmatched++;
            return;
        }

        if (question.answerSource === "manual") {
            protectedAnswers++;

            question.answerMatch = {
                status: "protected",
                current: question.answerIndex,
                incoming: answer
            };

            matched++;
            return;
        }

        const previous = question.answerIndex;

        question.answerIndex = answer;
        question.answerSource = "answer_key";

        const wasChanged = previous !== answer;

        question.answerMatch = {
            status: "matched",
            previous,
            current: answer,
            changed: wasChanged
        };

        matched++;

        if (wasChanged) {
            changed++;
        } else {
            unchanged++;
        }
    });

    renderQuestions();

    showStatus(
        `Answer matching complete.\n\n` +
        `Matched: ${matched}\n` +
        `Changed: ${changed}\n` +
        `Unchanged: ${unchanged}\n` +
        `Unmatched: ${unmatched}\n` +
        `Manual answers protected: ${protectedAnswers}\n` +
        `Duplicate answer entries: ${parsed.duplicates.length}\n\n` +
        `Please verify every answer before submission.`
    );
}


// ==================================================
// ANSWER PDF PAGE ASSIGNMENT
// ==================================================

function renderAnswerPages() {
    if (
        !elements.answerPagesContainer ||
        !elements.answerPagesList
    ) {
        showStatus(
            "Answer-page assignment elements are missing from the HTML."
        );

        return;
    }

    elements.answerPagesList.innerHTML = "";

    answerPDFPages.forEach(page => {
        const wrapper = document.createElement("div");

        wrapper.className = "question-card";

        const heading = document.createElement("h4");

        heading.textContent =
            `Answer PDF — Page ${page.page}`;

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
                (
                    !/^\d{4}$/.test(value) ||
                    Number(value) < 1900 ||
                    Number(value) > 2099
                )
            ) {
                showStatus(
                    "Enter a valid four-digit examination year."
                );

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

        wrapper.append(
            heading,
            label,
            input,
            preview
        );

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


// ==================================================
// QUESTION IMAGE PREVIEW
// ==================================================

function renderQuestionImage(question, card) {
    const wrapper = document.createElement("div");

    wrapper.className = "question-image-section";

    const label = document.createElement("label");

    label.textContent =
        "Question image or diagram (optional)";

    wrapper.appendChild(label);

    if (question.imagePreview) {
        const preview = document.createElement("img");

        preview.src = question.imagePreview;
        preview.alt = `Question ${question.number} diagram`;

        preview.style.display = "block";
        preview.style.maxWidth = "100%";
        preview.style.maxHeight = "280px";
        preview.style.objectFit = "contain";
        preview.style.margin = "10px 0";

        wrapper.appendChild(preview);

        const confirmation = document.createElement("label");

        const checkbox = document.createElement("input");

        checkbox.type = "checkbox";
        checkbox.checked = Boolean(question.imageConfirmed);

        checkbox.addEventListener("change", () => {
            question.imageConfirmed = checkbox.checked;
            updateSubmitButton();
        });

        confirmation.append(
            checkbox,
            document.createTextNode(
                " I have checked this image and it belongs to this question."
            )
        );

        wrapper.appendChild(confirmation);

        const removeButton = document.createElement("button");

        removeButton.type = "button";
        removeButton.textContent = "Remove detected image";

        removeButton.addEventListener("click", () => {
            if (question.imagePreview) {
                URL.revokeObjectURL(question.imagePreview);
            }

            question.imagePreview = "";
            question.imageFile = null;
            question.imageDetected = false;
            question.imageConfirmed = false;

            renderQuestions();
        });

        wrapper.appendChild(removeButton);
    }

    const imageInput = document.createElement("input");

    imageInput.type = "file";
    imageInput.accept =
        "image/jpeg,image/png,image/webp";

    imageInput.addEventListener("change", () => {
        const file = imageInput.files?.[0];

        if (!file) return;

        if (file.size > MAX_IMAGE_SIZE) {
            showStatus("Image must not exceed 5 MB.");

            imageInput.value = "";

            return;
        }

        if (
            question.imagePreview &&
            question.imageDetected
        ) {
            URL.revokeObjectURL(question.imagePreview);
        }

        question.imageFile = file;
        question.imageDetected = false;
        question.imageConfirmed = true;

        question.imagePreview =
            URL.createObjectURL(file);

        renderQuestions();

        showStatus(
            `Image selected for question ${question.number}.`
        );
    });

    wrapper.appendChild(imageInput);

    card.appendChild(wrapper);
}


// ==================================================
// RENDER QUESTIONS
// ==================================================

function renderQuestions() {
    elements.reviewList.innerHTML = "";

    if (!extractedQuestions.length) {
        elements.reviewList.textContent =
            "No questions found.";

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

        const questionInput =
            document.createElement("textarea");

        questionInput.value = question.question;
        questionInput.placeholder = "Question text";

        questionInput.addEventListener("input", () => {
            question.question = questionInput.value;
            updateSubmitButton();
        });

        card.appendChild(questionInput);

        renderQuestionImage(question, card);

        question.options.forEach((option, optionIndex) => {
            const wrapper = document.createElement("div");

            wrapper.style.margin = "8px 0";
            wrapper.style.padding = "8px";
            wrapper.style.border = "1px solid #888";
            wrapper.style.borderRadius = "6px";

            const isSelected =
                question.answerIndex === optionIndex;

            if (isSelected) {
                wrapper.style.border =
                    "2px solid #239b56";

                wrapper.style.background =
                    "rgba(35,155,86,0.10)";
            }

            const label = document.createElement("label");

            const letter =
                String.fromCharCode(65 + optionIndex);

            label.textContent =
                isSelected
                    ? `${letter}. SELECTED ANSWER`
                    : `${letter}.`;

            const input = document.createElement("input");

            input.className = "option-input";
            input.type = "text";
            input.value = option;

            input.placeholder = `Option ${letter}`;

            input.addEventListener("input", () => {
                question.options[optionIndex] =
                    input.value;

                updateSubmitButton();
            });

            wrapper.append(label, input);

            card.appendChild(wrapper);
        });

        const metadata = document.createElement("div");

        metadata.className = "question-meta";

        const fields = [
            {
                label: "Year",
                key: "year"
            },
            {
                label: "Topic",
                key: "topic"
            },
            {
                label: "Explanation",
                key: "explanation"
            }
        ];

        fields.forEach(field => {
            const wrapper = document.createElement("div");

            const label = document.createElement("label");

            const input = document.createElement("input");

            label.textContent = field.label;

            input.type = "text";
            input.value = question[field.key] || "";

            input.addEventListener("input", () => {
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

            question.answerSource = "manual";

            question.answerMatch = {
                status: "manually_corrected"
            };

            renderQuestions();
        });

        answerWrapper.append(
            answerLabel,
            answerSelect
        );

        metadata.appendChild(answerWrapper);

        const answerStatus = document.createElement("p");

        if (
            question.answerMatch?.status === "matched"
        ) {
            const current =
                getAnswerLetter(question.answerMatch.current);

            const previous =
                getAnswerLetter(question.answerMatch.previous);

            answerStatus.textContent =
                question.answerMatch.changed
                    ? `Answer key matched. Changed from ${previous || "unanswered"} to ${current}.`
                    : `Answer key matched: ${current}. Previous answer was unchanged.`;

        } else if (
            question.answerMatch?.status === "protected"
        ) {
            answerStatus.textContent =
                "Manual answer protected. The answer key did not overwrite it.";

        } else if (
            question.answerMatch?.status === "unmatched"
        ) {
            answerStatus.textContent =
                "No matching answer was found for this question.";

        } else if (
            question.answerMatch?.status === "manually_corrected"
        ) {
            answerStatus.textContent =
                "Manually selected answer. Protected from automatic matching.";

        } else {
            answerStatus.textContent =
                question.answerIndex === null
                    ? "Answer status: Unanswered."
                    : "Answer status: Answer provided — verify manually.";
        }

        metadata.appendChild(answerStatus);

        const sourceInfo = document.createElement("p");

        sourceInfo.textContent =
            `Source pages: ${
                (question.sourcePages || []).join(", ") || "Manual"
            }`;

        metadata.appendChild(sourceInfo);

        if (question.duplicate) {
            const duplicateWarning =
                document.createElement("p");

            duplicateWarning.textContent =
                "Warning: This question may be a duplicate.";

            duplicateWarning.style.color = "#d97706";

            metadata.appendChild(duplicateWarning);
        }

        const validation = validateRecord(question);

        if (validation) {
            const warning = document.createElement("p");

            warning.textContent = validation;

            warning.style.color = "#dc2626";

            metadata.appendChild(warning);
        }

        card.appendChild(metadata);

        elements.reviewList.appendChild(card);
    });

    updateSubmitButton();
}


// ==================================================
// VALIDATION
// ==================================================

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


// ==================================================
// DUPLICATE DETECTION
// ==================================================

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


// ==================================================
// EXTRACT QUESTION PDF
// ==================================================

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

        showStatus(
            "Extracting questions and detecting embedded images..."
        );

        const result = await extractPDFText(
            file,
            true
        );

        questionPDF = result.pdf;
        questionPDFPages = result.pages;

        extractedQuestions = parseQuestions(
            result.lines
        );

        extractedQuestions.forEach(question => {
            question.subject = elements.subject.value;

            if (!question.year) {
                question.year = getYearFallback();
            }

            question.difficulty = 3;
        });

        if (!extractedQuestions.length) {
            showStatus(
                "No questions were detected. Check the PDF text and formatting."
            );

            return;
        }

        showStatus(
            `Questions detected: ${extractedQuestions.length}.\n` +
            `Now checking for diagrams and embedded images...`
        );

        const imageResult =
            await detectAndCaptureQuestionImages(
                questionPDF,
                questionPDFPages
            );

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
            `Question extraction complete.\n\n` +
            `Pages processed: ${result.pageCount}\n` +
            `Questions detected: ${extractedQuestions.length}\n` +
            `Image objects detected in question regions: ${imageResult.detected}\n` +
            `Images captured: ${imageResult.captured}\n` +
            `Image capture failures: ${imageResult.failed}\n\n` +
            `Review the questions and diagrams before continuing.`
        );

    } catch (error) {
        console.error(error);

        showStatus(
            "Extraction failed: " + error.message
        );

    } finally {
        elements.extract.disabled =
            !(currentUser && currentUser.uid === ADMIN_UID);

        updateSubmitButton();
    }
});


// ==================================================
// SYNTHETIC TEST QUESTIONS
// ==================================================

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
            answerSource: "manual",

            explanation:
                "Chloroplasts contain chlorophyll and are the main sites of photosynthesis.",

            topic: "Cell Biology",
            difficulty: 3,

            sourcePages: [],
            sourcePositions: [],

            imageFile: null,
            imagePreview: "",
            imageDetected: false,
            imageConfirmed: false,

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
            answerSource: "manual",

            explanation:
                "White blood cells are involved in the body's immune defence.",

            topic: "Transport System",
            difficulty: 3,

            sourcePages: [],
            sourcePositions: [],

            imageFile: null,
            imagePreview: "",
            imageDetected: false,
            imageConfirmed: false,

            duplicate: false
        }
    ];

    answerKey = {};
    answerPDFPages = [];

    questionPDF = null;
    questionPDFPages = [];

    pdfDerived = false;
    syntheticMode = true;

    if (elements.answerPagesContainer) {
        elements.answerPagesContainer.style.display = "none";
    }

    checkDuplicates();

    renderQuestions();

    showStatus(
        "Two synthetic test questions have been loaded."
    );
});


// ==================================================
// LOAD ANSWER PDF
// ==================================================

elements.matchAnswers.addEventListener("click", async () => {
    try {
        const file = elements.answerFile.files[0];

        if (!file) {
            showStatus("Select an answer-key PDF first.");
            return;
        }

        elements.matchAnswers.disabled = true;

        showStatus("Reading answer PDF...");

        const result = await extractPDFText(
            file,
            false
        );

        answerPDFPages = [];

        for (
            let page = 1;
            page <= result.pageCount;
            page++
        ) {
            answerPDFPages.push({
                page,
                year: "",
                lines: result.lines.filter(
                    line => line.page === page
                )
            });
        }

        renderAnswerPages();

        answerKey = {};

        showStatus(
            `Answer PDF processed: ${result.pageCount} pages.\n\n` +
            `Assign the examination year on the page where each new year's answers begin.\n` +
            `The year will carry forward to following pages.\n\n` +
            `Then select Apply Answer Matches.`
        );

    } catch (error) {
        console.error(error);

        showStatus(
            "Answer PDF processing failed: " + error.message
        );

    } finally {
        elements.matchAnswers.disabled =
            !(currentUser && currentUser.uid === ADMIN_UID);
    }
});


// ==================================================
// SUPABASE QUESTION IMAGE UPLOAD
// ==================================================

async function uploadQuestionImage(file, questionNumber) {
    if (!file) return null;

    const token = await currentUser.getIdToken();

    const formData = new FormData();

    formData.append("file", file);

    formData.append(
        "questionNumber",
        String(questionNumber)
    );

    const response = await fetch(
        SUPABASE_FUNCTION,
        {
            method: "POST",

            headers: {
                Authorization: `Bearer ${token}`,
                apikey: SUPABASE_KEY
            },

            body: formData
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(
            result.error ||
            "Question image upload failed."
        );
    }

    return {
        bucket: result.bucket,
        path: result.path
    };
}


// ==================================================
// SUBMIT TO FIREBASE PENDING REVIEW
// ==================================================

elements.submitReviewed.addEventListener("click", async event => {
    event.preventDefault();

    // Prevent double clicks and duplicate submissions.
    if (isSubmitting) return;

    try {
        if (
            !currentUser ||
            currentUser.uid !== ADMIN_UID
        ) {
            throw new Error(
                "Administrator access required."
            );
        }

        if (
            pdfDerived &&
            !elements.rightsConfirmed?.checked
        ) {
            throw new Error(
                "Confirm that you have permission to submit these questions."
            );
        }

        if (!extractedQuestions.length) {
            throw new Error(
                "There are no questions to submit."
            );
        }

        for (
            let index = 0;
            index < extractedQuestions.length;
            index++
        ) {
            const question = extractedQuestions[index];

            const error = validateRecord(question);

            if (error) {
                throw new Error(
                    `Question ${question.number || index + 1}: ${error}`
                );
            }

            if (
                question.imageDetected &&
                question.imagePreview &&
                !question.imageConfirmed
            ) {
                throw new Error(
                    `Please confirm or remove the detected image for question ${question.number}.`
                );
            }
        }

        isSubmitting = true;
        updateSubmitButton();

        showStatus(
            "Submitting questions to the Final Approval Queue..."
        );

        const queueRef = ref(
            database,
            "pendingQuestions"
        );

        const submitted = [];

        for (const question of extractedQuestions) {
            const newQuestionRef = push(queueRef);

            const explanation =
                (question.explanation || "").trim();

            const hasAnswer =
                question.answerIndex !== null &&
                question.answerIndex !== undefined;

            let image = null;

            if (question.imageFile) {
                showStatus(
                    `Uploading image for question ${question.number}...`
                );

                image = await uploadQuestionImage(
                    question.imageFile,
                    question.number
                );
            }

            const timestamp = Date.now();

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

                sourcePages:
                    question.sourcePages || [],

                sourceQuestionNumber:
                    question.number || null,

                verified: false,

                reviewStatus: "pending_review",

                importedAt: timestamp,
                submittedAt: timestamp,
                createdAt: timestamp,
                updatedAt: timestamp,

                importedBy: currentUser.uid,

                sourceType: syntheticMode
                    ? "synthetic_test"
                    : "pdf_import"
            };

            await set(
                newQuestionRef,
                record
            );

            submitted.push(newQuestionRef.key);
        }

        showStatus(
            `Successfully submitted ${submitted.length} questions to the Final Approval Queue.`
        );

        extractedQuestions.forEach(question => {
            if (question.imagePreview) {
                URL.revokeObjectURL(question.imagePreview);
            }
        });

        extractedQuestions = [];

        answerKey = {};
        answerPDFPages = [];

        questionPDF = null;
        questionPDFPages = [];

        pdfDerived = false;
        syntheticMode = false;

        elements.reviewList.innerHTML = "";

        if (elements.answerPagesContainer) {
            elements.answerPagesContainer.style.display = "none";
        }

        if (elements.rightsConfirmed) {
            elements.rightsConfirmed.checked = false;
        }

    } catch (error) {
        console.error(error);

        showStatus(
            "Submission failed: " + error.message
        );

    } finally {
        isSubmitting = false;
        updateSubmitButton();
    }
});


// ==================================================
// FINAL INITIALIZATION
// ==================================================

if (elements.rightsConfirmed) {
    elements.rightsConfirmed.addEventListener(
        "change",
        updateSubmitButton
    );
}

updateSubmitButton();
