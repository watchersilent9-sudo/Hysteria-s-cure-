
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
const RENDER_SCALE = 1.5;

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

let currentUser = null;
let extractedQuestions = [];
let answerKey = {};
let answerPDFPages = [];
let pdfDerived = false;
let syntheticMode = false;

// ==================================================
// BASIC UTILITIES
// ==================================================

function showStatus(message) {
    elements.status.textContent = message;
}

function cleanText(value) {
    return String(value || "")
        .replace(/\s+/g, " ")
        .trim();
}

function getYearFallback() {
    const value = elements.yearRange.value.trim();

    const match = value.match(/\b(?:19|20)\d{2}\b/);

    return match ? match[0] : "";
}

function escapeHTML(value) {
    return String(value || "").replace(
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

function makeFileName(number) {
    return `question-${number}-diagram.png`;
}

// ==================================================
// ADMIN AUTHENTICATION
// ==================================================

onAuthStateChanged(auth, user => {
    currentUser = user;

    const allowed = user && user.uid === ADMIN_UID;

    elements.extract.disabled = !allowed;
    elements.addSynthetic.disabled = !allowed;
    elements.matchAnswers.disabled = !allowed;

    if (!allowed) {
        elements.submitReviewed.disabled = true;
        showStatus("Access denied. Administrator login required.");
        return;
    }

    showStatus("Administrator verified. Ready to import questions.");
    updateSubmitButton();
});

// ==================================================
// PDF TEXT EXTRACTION WITH POSITIONS
// ==================================================

async function extractPDFText(file) {
    if (!file || file.type !== "application/pdf") {
        throw new Error("Please select a valid PDF file.");
    }

    const buffer = await file.arrayBuffer();

    const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(buffer)
    }).promise;

    const pages = [];

    for (let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++) {

        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();

        const viewport = page.getViewport({
            scale: RENDER_SCALE
        });

        const positionedItems = [];

        for (const item of content.items) {
            if (!item.str || !item.str.trim()) continue;

            const x = item.transform[4];
            const y = item.transform[5];

            const viewportPoint =
                viewport.convertToViewportPoint(x, y);

            positionedItems.push({
                text: item.str.trim(),
                x: viewportPoint[0],
                y: viewportPoint[1]
            });
        }

        const grouped = [];

        positionedItems.sort((a, b) => {
            if (Math.abs(a.y - b.y) > 4) {
                return a.y - b.y;
            }

            return a.x - b.x;
        });

        for (const item of positionedItems) {
            let line = grouped.find(
                candidate =>
                    Math.abs(candidate.y - item.y) <= 4
            );

            if (!line) {
                line = {
                    y: item.y,
                    items: []
                };

                grouped.push(line);
            }

            line.items.push(item);
        }

        const lines = grouped
            .sort((a, b) => a.y - b.y)
            .map(line => ({
                text: line.items
                    .sort((a, b) => a.x - b.x)
                    .map(item => item.text)
                    .join(" ")
                    .trim(),

                y: line.y,
                page: pageNumber
            }))
            .filter(line => line.text);

        // Inspect PDF graphics for image and drawing operations.
        const operatorList = await page.getOperatorList();

        const visualOperations = new Set([
            "paintImageXObject",
            "paintInlineImageXObject",
            "paintImageMaskXObject",
            "paintJpegXObject",
            "paintImageXObjectRepeat",
            "paintInlineImageXObjectGroup",
            "constructPath",
            "shadingFill"
        ]);

        const hasVisualContent =
            operatorList.fnArray.some(operation => {
                const name = Object.keys(pdfjsLib.OPS)
                    .find(key => pdfjsLib.OPS[key] === operation);

                return name && visualOperations.has(name);
            });

        pages.push({
            page: pageNumber,
            width: viewport.width,
            height: viewport.height,
            lines,
            hasVisualContent
        });
    }

    return {
        pages,
        pageCount: pdf.numPages
    };
}

// ==================================================
// QUESTION-LINE DETECTION
// ==================================================

function isAnswerKeyLine(text) {
    const cleaned = cleanText(text);

    if (!cleaned) return false;

    const matches = [
        ...cleaned.matchAll(
            /(?:^|[\s,;])(\d{1,3})\s*[\).:\-]?\s*([A-D])(?=[\s,;]|$)/gi
        )
    ];

    // A line containing several number-letter pairs is
    // much more likely to be an answer-key row.
    if (matches.length >= 2) return true;

    if (
        /ANSWER\s*KEY|ANSWERS\s*TO|CORRECT\s*OPTIONS/i.test(cleaned)
    ) {
        return true;
    }

    return false;
}

function detectQuestionStart(text) {
    const cleaned = cleanText(text);

    if (isAnswerKeyLine(cleaned)) return null;

    const match = cleaned.match(
        /^(\d{1,3})\s*[.)]\s*(.*)$/
    );

    if (!match) return null;

    const number = Number(match[1]);

    if (number < 1 || number > 300) return null;

    return {
        number,
        text: match[2] || ""
    };
}

function detectOption(text) {
    const cleaned = cleanText(text);

    const match = cleaned.match(
        /^\(?([A-D])\)?\s*[.):]\s*(.*)$/i
    );

    if (!match) return null;

    return {
        index: match[1].toUpperCase().charCodeAt(0) - 65,
        text: match[2] || ""
    };
}

// ==================================================
// QUESTION PARSING
// ==================================================

function parseQuestions(pages) {
    const questions = [];

    let current = null;
    let activeYear = getYearFallback();

    function finishCurrent() {
        if (!current) return;

        current.question = cleanText(current.question);

        current.options = current.options.map(cleanText);

        if (current.question) {
            questions.push(current);
        }

        current = null;
    }

    for (const page of pages) {
        for (const line of page.lines) {
            const text = cleanText(line.text);

            if (!text) continue;

            const yearMatch = text.match(
                /\b(19|20)\d{2}\b/
            );

            if (
                yearMatch &&
                /JAMB|UTME|WAEC|NECO|YEAR|QUESTIONS|PAPER|OBJECTIVE/i.test(text)
            ) {
                activeYear = yearMatch[0];
            }

            const questionStart = detectQuestionStart(text);

            if (questionStart) {
                finishCurrent();

                current = {
                    number: questionStart.number,
                    year: activeYear,
                    question: questionStart.text,
                    options: ["", "", "", ""],
                    answerIndex: null,
                    explanation: "",
                    topic: "",
                    difficulty: 3,
                    sourcePages: [page.page],
                    sourcePositions: [{
                        page: page.page,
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

            const option = detectOption(text);

            if (option) {
                current.options[option.index] = option.text;
            } else {
                const hasOptions =
                    current.options.some(Boolean);

                if (!hasOptions) {
                    current.question += " " + text;
                } else {
                    const lastOptionIndex =
                        current.options
                            .map((value, index) => ({
                                value,
                                index
                            }))
                            .filter(item => item.value)
                            .pop()?.index;

                    if (lastOptionIndex !== undefined) {
                        current.options[lastOptionIndex] +=
                            " " + text;
                    }
                }
            }

            if (!current.sourcePages.includes(page.page)) {
                current.sourcePages.push(page.page);
            }
        }
    }

    finishCurrent();

    // Stable numerical order, preserving the original number.
    questions.sort((a, b) => {
        const yearA = Number(a.year) || 0;
        const yearB = Number(b.year) || 0;

        if (yearA !== yearB) return yearA - yearB;

        return a.number - b.number;
    });

    return questions;
}

// ==================================================
// QUESTION DIAGRAM EXTRACTION
// ==================================================

async function createQuestionRegionImage(
    pdf,
    pageNumber,
    top,
    bottom,
    questionNumber
) {
    const page = await pdf.getPage(pageNumber);

    const viewport = page.getViewport({
        scale: RENDER_SCALE
    });

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", {
        alpha: false
    });

    const safeTop = Math.max(0, top - 18);

    const safeBottom = Math.min(
        viewport.height,
        bottom - 5
    );

    const cropHeight = Math.max(
        60,
        safeBottom - safeTop
    );

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    await page.render({
        canvasContext: context,
        viewport
    }).promise;

    const cropCanvas = document.createElement("canvas");
    const cropContext = cropCanvas.getContext("2d", {
        alpha: false
    });

    cropCanvas.width = canvas.width;
    cropCanvas.height = Math.ceil(cropHeight);

    cropContext.drawImage(
        canvas,
        0,
        safeTop,
        canvas.width,
        cropHeight,
        0,
        0,
        canvas.width,
        cropHeight
    );

    const blob = await new Promise(resolve => {
        cropCanvas.toBlob(resolve, "image/png");
    });

    canvas.width = 0;
    canvas.height = 0;

    if (!blob) {
        throw new Error(
            `Could not capture diagram for question ${questionNumber}.`
        );
    }

    if (blob.size > MAX_IMAGE_SIZE) {
        throw new Error(
            `Captured image for question ${questionNumber} exceeds 5 MB.`
        );
    }

    return new File(
        [blob],
        makeFileName(questionNumber),
        { type: "image/png" }
    );
}

async function detectAndCaptureQuestionImages(
    file,
    pages,
    questions
) {
    const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(await file.arrayBuffer())
    }).promise;

    const pageMap = new Map(
        pages.map(page => [page.page, page])
    );

    let detected = 0;
    let captured = 0;
    let failed = 0;

    for (let index = 0; index < questions.length; index++) {
        const question = questions[index];

        const position = question.sourcePositions[0];

        if (!position) continue;

        const pageData = pageMap.get(position.page);

        if (!pageData || !pageData.hasVisualContent) {
            continue;
        }

        detected++;

        const nextQuestion = questions
            .slice(index + 1)
            .find(candidate =>
                candidate.sourcePositions.some(
                    item => item.page === position.page
                )
            );

        let bottom = pageData.height;

        if (nextQuestion) {
            const nextPosition =
                nextQuestion.sourcePositions.find(
                    item => item.page === position.page
                );

            if (nextPosition) {
                bottom = nextPosition.y;
            }
        }

        try {
            const imageFile =
                await createQuestionRegionImage(
                    pdf,
                    position.page,
                    position.y,
                    bottom,
                    question.number
                );

            question.imageFile = imageFile;
            question.imageDetected = true;
            question.imagePreview =
                URL.createObjectURL(imageFile);

            // Automatically detected images require
            // manual confirmation in the review card.
            question.imageConfirmed = false;

            captured++;

        } catch (error) {
            console.error(error);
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
// IMAGE PREVIEW CLEANUP
// ==================================================

function clearImagePreview(question) {
    if (question.imagePreview) {
        URL.revokeObjectURL(question.imagePreview);
    }

    question.imagePreview = "";
    question.imageFile = null;
    question.imageDetected = false;
    question.imageConfirmed = false;
}

// ==================================================
// QUESTION REVIEW UI
// ==================================================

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

        const questionInput =
            document.createElement("textarea");

        questionInput.value = question.question;
        questionInput.placeholder = "Question text";

        questionInput.addEventListener("input", () => {
            question.question = questionInput.value;
            updateSubmitButton();
        });

        card.appendChild(questionInput);

        // ------------------------------------------
        // IMAGE REVIEW
        // ------------------------------------------

        const imageSection = document.createElement("div");
        imageSection.style.margin = "12px 0";

        const imageTitle = document.createElement("strong");
        imageTitle.textContent = "Question diagram or image";

        imageSection.appendChild(imageTitle);

        if (question.imagePreview) {
            const preview = document.createElement("img");

            preview.src = question.imagePreview;
            preview.alt =
                `Detected visual for question ${question.number}`;

            preview.style.display = "block";
            preview.style.width = "100%";
            preview.style.maxHeight = "320px";
            preview.style.objectFit = "contain";
            preview.style.marginTop = "10px";
            preview.style.border = "1px solid #88888866";
            preview.style.borderRadius = "8px";

            imageSection.appendChild(preview);

            const confirmation =
                document.createElement("label");

            confirmation.style.display = "flex";
            confirmation.style.alignItems = "center";
            confirmation.style.gap = "8px";
            confirmation.style.marginTop = "10px";

            const checkbox = document.createElement("input");

            checkbox.type = "checkbox";
            checkbox.checked = question.imageConfirmed;
            checkbox.style.width = "auto";

            checkbox.addEventListener("change", () => {
                question.imageConfirmed = checkbox.checked;
                updateSubmitButton();
            });

            confirmation.append(
                checkbox,
                document.createTextNode(
                    "I confirm this image belongs to this question."
                )
            );

            imageSection.appendChild(confirmation);

            const removeButton =
                document.createElement("button");

            removeButton.type = "button";
            removeButton.className = "secondary-button";
            removeButton.textContent = "Remove detected image";

            removeButton.addEventListener("click", () => {
                clearImagePreview(question);
                renderQuestions();
            });

            imageSection.appendChild(removeButton);

        } else {
            const noImage = document.createElement("p");

            noImage.textContent =
                "No automatic image was attached. You can add one manually.";

            imageSection.appendChild(noImage);
        }

        const manualLabel = document.createElement("label");
        manualLabel.textContent = "Upload or replace image";

        const imageInput = document.createElement("input");

        imageInput.type = "file";
        imageInput.accept =
            "image/jpeg,image/png,image/webp,image/gif";

        imageInput.addEventListener("change", () => {
            const file = imageInput.files?.[0];

            if (!file) return;

            if (file.size > MAX_IMAGE_SIZE) {
                showStatus("Image must not exceed 5 MB.");
                imageInput.value = "";
                return;
            }

            clearImagePreview(question);

            question.imageFile = file;
            question.imagePreview =
                URL.createObjectURL(file);

            question.imageDetected = false;
            question.imageConfirmed = true;

            renderQuestions();

            showStatus(
                `Manual image selected for question ${question.number}.`
            );
        });

        imageSection.append(manualLabel, imageInput);
        card.appendChild(imageSection);

        // ------------------------------------------
        // OPTIONS
        // ------------------------------------------

        question.options.forEach((option, optionIndex) => {
            const input = document.createElement("input");

            input.className = "option-input";
            input.type = "text";
            input.value = option;

            input.placeholder =
                `Option ${String.fromCharCode(65 + optionIndex)}`;

            input.addEventListener("input", () => {
                question.options[optionIndex] = input.value;
                updateSubmitButton();
            });

            card.appendChild(input);
        });

        // ------------------------------------------
        // METADATA
        // ------------------------------------------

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
            label.textContent = field.label;

            const input = document.createElement("input");
            input.type = "text";
            input.value = question[field.key] || "";

            input.addEventListener("input", () => {
                question[field.key] = input.value;
                updateSubmitButton();
            });

            wrapper.append(label, input);
            metadata.appendChild(wrapper);
        });

        // ------------------------------------------
        // ANSWER
        // ------------------------------------------

        const answerWrapper = document.createElement("div");

        const answerLabel = document.createElement("label");
        answerLabel.textContent = "Correct answer";

        const answerSelect = document.createElement("select");

        answerSelect.innerHTML = `
            <option value="">Unanswered</option>
            <option value="0">A</option>
            <option value="1">B</option>
            <option value="2">C</option>
            <option value="3">D</option>
        `;

        answerSelect.value =
            question.answerIndex == null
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
            question.answerIndex == null
                ? "Answer status: Unanswered"
                : "Answer status: Provided — verify manually.";

        metadata.appendChild(answerStatus);

        card.appendChild(metadata);

        // ------------------------------------------
        // SOURCE INFORMATION
        // ------------------------------------------

        const source = document.createElement("small");

        source.textContent =
            `Original question number: ${question.number} | ` +
            `PDF page(s): ${question.sourcePages.join(", ")}`;

        card.appendChild(source);

        if (question.duplicate) {
            const warning = document.createElement("p");

            warning.textContent =
                "Possible duplicate detected. Check this question.";

            warning.style.color = "#d97706";
            card.appendChild(warning);
        }

        elements.reviewList.appendChild(card);
    });

    updateSubmitButton();
}

// ==================================================
// VALIDATION
// ==================================================

function validateRecord(question) {
    if (!cleanText(question.question)) {
        return "Question text is missing.";
    }

    if (
        !Array.isArray(question.options) ||
        question.options.length !== 4 ||
        question.options.some(option => !cleanText(option))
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

    if (
        question.imageDetected &&
        question.imageFile &&
        !question.imageConfirmed
    ) {
        return "Confirm or remove the automatically detected image.";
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

        showStatus("Reading question PDF...");

        const result = await extractPDFText(file);

        extractedQuestions = parseQuestions(result.pages);

        if (!extractedQuestions.length) {
            showStatus(
                "No questions detected. The PDF may be scanned or image-only."
            );

            return;
        }

        extractedQuestions.forEach(question => {
            question.subject = elements.subject.value;
            question.difficulty = 3;
        });

        showStatus(
            `Detected ${extractedQuestions.length} questions. ` +
            "Inspecting diagrams and page graphics..."
        );

        const imageResult =
            await detectAndCaptureQuestionImages(
                file,
                result.pages,
                extractedQuestions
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
            `Question extraction complete.\n` +
            `Pages processed: ${result.pageCount}\n` +
            `Questions detected: ${extractedQuestions.length}\n` +
            `Pages with visual content: ${
                result.pages.filter(page => page.hasVisualContent).length
            }\n` +
            `Question regions captured: ${imageResult.captured}\n` +
            `Capture failures: ${imageResult.failed}\n\n` +
            `Review the question images and confirm each correct association.`
        );

    } catch (error) {
        console.error(error);

        showStatus("Extraction failed: " + error.message);

    } finally {
        elements.extract.disabled = false;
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

    pdfDerived = false;
    syntheticMode = true;

    if (elements.answerPagesContainer) {
        elements.answerPagesContainer.style.display = "none";
    }

    checkDuplicates();
    renderQuestions();

    showStatus("Two synthetic test questions have been loaded.");
});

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
        heading.textContent = `Answer PDF — Page ${page.page}`;

        const label = document.createElement("label");

        label.textContent =
            "Examination year beginning on this page:";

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

    applyButton.addEventListener("click", applyAnswerMatches);

    elements.answerPagesList.appendChild(applyButton);

    elements.answerPagesContainer.style.display = "block";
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
            activeYear = page.year;
        }

        if (!activeYear) continue;

        for (const line of page.lines) {
            const text = cleanText(line.text);

            const pattern =
                /(?:^|[\s,;])(\d{1,3})\s*[-.):]?\s*([A-D])(?=[\s,;]|$)/gi;

            let match;

            while ((match = pattern.exec(text)) !== null) {
                const number = Number(match[1]);

                if (number < 1 || number > 300) continue;

                const answer =
                    match[2].toUpperCase().charCodeAt(0) - 65;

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
// ANSWER PDF MATCHING
// ==================================================

elements.matchAnswers.addEventListener("click", async () => {
    try {
        const file = elements.answerFile.files[0];

        if (!file) {
            showStatus("Select an answer-key PDF first.");
            return;
        }

        showStatus("Reading answer PDF...");

        const result = await extractPDFText(file);

        answerPDFPages = result.pages.map(page => ({
            page: page.page,
            year: "",
            lines: page.lines
        }));

        renderAnswerPages();

        answerKey = {};

        showStatus(
            `Answer PDF processed: ${result.pageCount} pages.\n` +
            "Assign the examination year where each new answer section begins."
        );

    } catch (error) {
        console.error(error);

        showStatus(
            "Answer PDF processing failed: " + error.message
        );
    }
});

// ==================================================
// APPLY ANSWERS BY YEAR + QUESTION NUMBER
// ==================================================

function applyAnswerMatches() {
    const parsed = parseAnswerKeyPages(answerPDFPages);

    answerKey = parsed.answers;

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
        `Unmatched: ${unmatched}\n` +
        `Duplicate answer entries ignored: ${parsed.duplicates.length}\n\n` +
        "Verify all matched answers manually."
    );
}

// ==================================================
// SUBMISSION BUTTON STATE
// ==================================================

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
        (
            pdfDerived &&
            !elements.rightsConfirmed.checked
        );
}

elements.rightsConfirmed.addEventListener(
    "change",
    updateSubmitButton
);

// ==================================================
// SUPABASE QUESTION IMAGE UPLOAD
// ==================================================

async function uploadQuestionImage(file, questionNumber) {
    if (!file) return null;

    const token = await currentUser.getIdToken();

    const formData = new FormData();

    formData.append("file", file);
    formData.append("questionNumber", String(questionNumber));

    const response = await fetch(SUPABASE_FUNCTION, {
        method: "POST",

        headers: {
            Authorization: `Bearer ${token}`,
            apikey: SUPABASE_KEY
        },

        body: formData
    });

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

// ==================================================
// SUBMIT TO PENDING REVIEW
// ==================================================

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

        for (let index = 0;
            index < extractedQuestions.length;
            index++) {

            const error =
                validateRecord(extractedQuestions[index]);

            if (error) {
                throw new Error(
                    `Question ${index + 1}: ${error}`
                );
            }

            if (extractedQuestions[index].duplicate) {
                throw new Error(
                    `Question ${index + 1} is marked as a possible duplicate. Review it first.`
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
                cleanText(question.explanation);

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

            const record = {
                subject:
                    question.subject ||
                    elements.subject.value ||
                    "Biology",

                topic: question.topic || "",

                question: cleanText(question.question),

                options: question.options.map(cleanText),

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

                sourceQuestionNumber: question.number || null,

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

        extractedQuestions.forEach(clearImagePreview);

        extractedQuestions = [];
        answerKey = {};
        answerPDFPages = [];

        elements.reviewList.innerHTML = "";

        if (elements.answerPagesContainer) {
            elements.answerPagesContainer.style.display = "none";
        }

        elements.rightsConfirmed.checked = false;

        pdfDerived = false;
        syntheticMode = false;

    } catch (error) {
        console.error(error);

        showStatus("Submission failed: " + error.message);

    } finally {
        updateSubmitButton();
    }
});

// ==================================================
// FINAL INITIALIZATION
// ==================================================

updateSubmitButton();
