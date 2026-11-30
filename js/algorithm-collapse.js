
/* Hysteria's Cure — Algorithm Collapse v0.3
 * Deterministic variant generation with source/answer integrity checks.
 * This module does not prove academic correctness or semantic equivalence.
 * Original records are never modified; returned variants are immutable.
 */

const LABELS = ["A", "B", "C", "D"];
const OPTION_COUNT = 4;

function stableHash(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalizeComparableText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function findDuplicateOptions(options) {
  const seen = new Map();
  const duplicates = [];

  options.forEach((option, index) => {
    const normalized = normalizeComparableText(option);
    if (!normalized) return;

    if (seen.has(normalized)) {
      duplicates.push({
        firstIndex: seen.get(normalized),
        duplicateIndex: index
      });
    } else {
      seen.set(normalized, index);
    }
  });

  return duplicates;
}

/** Validate an original Question Bank record before transformation. */
export function validateOriginalQuestion(question) {
  const errors = [];
  const warnings = [];

  if (!question || typeof question !== "object" || Array.isArray(question)) {
    return {
      valid: false,
      errors: ["Question record must be an object."],
      warnings
    };
  }

  if (!isNonEmptyString(question.question)) {
    errors.push("Question text is missing.");
  }

  if (!Array.isArray(question.options)) {
    errors.push("Options must be an array.");
  } else {
    if (question.options.length !== OPTION_COUNT) {
      errors.push(
        `Exactly ${OPTION_COUNT} options are required; found ${question.options.length}.`
      );
    }

    question.options.forEach((option, index) => {
      if (!isNonEmptyString(option)) {
        errors.push(
          `Option ${LABELS[index] || index + 1} is empty or is not text.`
        );
      }
    });

    for (const duplicate of findDuplicateOptions(question.options)) {
      errors.push(
        `Options ${LABELS[duplicate.firstIndex]} and ${LABELS[duplicate.duplicateIndex]} are duplicates.`
      );
    }
  }

  if (
    !Number.isInteger(question.answerIndex) ||
    question.answerIndex < 0 ||
    question.answerIndex >= OPTION_COUNT
  ) {
    errors.push("Correct-answer index must be an integer from 0 to 3.");
  }

  if (
    Array.isArray(question.options) &&
    isNonEmptyString(question.options?.[question.answerIndex]) === false
  ) {
    errors.push("The selected correct answer is empty.");
  }

  if (!isNonEmptyString(question.explanation)) {
    warnings.push(
      "No explanation is supplied; explanation consistency cannot be checked."
    );
  }

  if (!isNonEmptyString(question.subject)) {
    warnings.push("Subject metadata is missing.");
  }

  if (!isNonEmptyString(question.topic)) {
    warnings.push("Topic metadata is missing.");
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

function rotateOptions(options, answerIndex, seed, targetAnswerIndex) {
  const distractorOrder = [0, 1, 2, 3].filter(
    index => index !== answerIndex
  );

  let state = seed || 1;

  for (let i = distractorOrder.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);

    [distractorOrder[i], distractorOrder[j]] = [
      distractorOrder[j],
      distractorOrder[i]
    ];
  }

  const answerPosition =
    ((targetAnswerIndex % OPTION_COUNT) + OPTION_COUNT) % OPTION_COUNT;

  const order = [];
  let distractorCursor = 0;

  for (let position = 0; position < OPTION_COUNT; position++) {
    order.push(
      position === answerPosition
        ? answerIndex
        : distractorOrder[distractorCursor++]
    );
  }

  return {
    options: order.map(index => options[index]),
    answerIndex: answerPosition,
    sourceOptionOrder: order
  };
}

function snapshotOriginal(question) {
  return {
    question: question.question,
    options: [...question.options],
    answerIndex: question.answerIndex,
    explanation: String(question.explanation ?? ""),
    subject: String(question.subject ?? ""),
    topic: String(question.topic ?? ""),
    difficulty: question.difficulty ?? null,
    sourceType: String(question.sourceType ?? ""),
    sourceDetails: String(question.sourceDetails ?? ""),
    syllabusObjective: String(question.syllabusObjective ?? ""),
    id: question.id ?? null
  };
}

function sameMultiset(left, right) {
  if (
    !Array.isArray(left) ||
    !Array.isArray(right) ||
    left.length !== right.length
  ) {
    return false;
  }

  const counts = new Map();

  for (const value of left) {
    const key = normalizeComparableText(value);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  for (const value of right) {
    const key = normalizeComparableText(value);
    const count = counts.get(key) || 0;

    if (!count) return false;

    if (count === 1) {
      counts.delete(key);
    } else {
      counts.set(key, count - 1);
    }
  }

  return counts.size === 0;
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }

  Object.freeze(value);

  for (const child of Object.values(value)) {
    deepFreeze(child);
  }

  return value;
}

/**
 * Validate structural integrity.
 * This is not an academic or semantic verifier.
 */
export function validateCollapseVariant(
  variant,
  originalQuestion = null
) {
  const errors = [];
  const warnings = [];

  if (!variant || typeof variant !== "object" || Array.isArray(variant)) {
    return {
      valid: false,
      errors: ["Variant must be an object."],
      warnings,
      checks: {}
    };
  }

  const source = originalQuestion || variant.originalSnapshot;
  const sourceCheck = validateOriginalQuestion(source);

  if (!sourceCheck.valid) {
    errors.push(
      "Original source snapshot is invalid: " +
      sourceCheck.errors.join(" ")
    );
  }

  warnings.push(...sourceCheck.warnings);

  if (!isNonEmptyString(variant.id)) {
    errors.push("Variant ID is missing.");
  }

  if (!isNonEmptyString(variant.originalQuestionId)) {
    errors.push("Original question ID is missing.");
  }

  if (!Number.isInteger(variant.sequence) || variant.sequence < 1) {
    errors.push("Variant sequence must be a positive integer.");
  }

  if (!isNonEmptyString(variant.question)) {
    errors.push("Variant question text is missing.");
  }

  if (
    !Array.isArray(variant.options) ||
    variant.options.length !== OPTION_COUNT ||
    variant.options.some(option => !isNonEmptyString(option))
  ) {
    errors.push(
      "Variant must contain exactly four non-empty text options."
    );
  } else {
    for (const duplicate of findDuplicateOptions(variant.options)) {
      errors.push(
        `Variant options ${LABELS[duplicate.firstIndex]} and ${LABELS[duplicate.duplicateIndex]} are duplicates.`
      );
    }
  }

  if (
    !Number.isInteger(variant.answerIndex) ||
    variant.answerIndex < 0 ||
    variant.answerIndex >= OPTION_COUNT
  ) {
    errors.push(
      "Variant correct-answer index must be an integer from 0 to 3."
    );
  }

  const sourceAnswer = source?.options?.[source?.answerIndex];
  const variantAnswer = variant?.options?.[variant?.answerIndex];

  const answerPreserved =
    typeof sourceAnswer === "string" &&
    typeof variantAnswer === "string" &&
    normalizeComparableText(sourceAnswer) ===
      normalizeComparableText(variantAnswer);

  if (!answerPreserved) {
    errors.push("The original correct-answer content was not preserved.");
  }

  const transformations = Array.isArray(variant.transformation)
    ? variant.transformation
    : [];

  const distractorsMutated = transformations.includes(
    "distractor_mutation"
  );

  let optionsConsistent = false;
  const declaredOrder = variant.sourceOptionOrder;

  if (!distractorsMutated) {
    optionsConsistent = sameMultiset(
      source?.options || [],
      variant?.options || []
    );

    if (!optionsConsistent) {
      errors.push("Options changed without declaring distractor mutation.");
    }

    if (!Array.isArray(declaredOrder)) {
      errors.push("Source option order metadata is missing.");
    } else {
      const isPermutation =
        declaredOrder.length === OPTION_COUNT &&
        [...declaredOrder]
          .sort((a, b) => a - b)
          .every((value, index) => value === index);

      if (!isPermutation) {
        errors.push(
          "Source option order is not a valid four-option permutation."
        );
      } else {
        const reconstructed = declaredOrder.map(
          index => source.options[index]
        );

        if (!sameMultiset(reconstructed, variant.options)) {
          errors.push(
            "Source option order does not match the displayed options."
          );
        }

        if (declaredOrder[variant.answerIndex] !== source.answerIndex) {
          errors.push(
            "Answer index does not point to the original correct option."
          );
        }
      }
    }
  } else {
    const mappingValid =
      Array.isArray(declaredOrder) &&
      declaredOrder.length === OPTION_COUNT &&
      declaredOrder.every(
        index =>
          Number.isInteger(index) &&
          (index === -1 || (index >= 0 && index < OPTION_COUNT))
      );

    if (!mappingValid) {
      errors.push(
        "Mutated options require sourceOptionOrder metadata using source indexes or -1 for generated distractors."
      );
    } else {
      let mappingErrors = 0;

      const usedSourceIndexes = declaredOrder.filter(
        index => index >= 0
      );

      if (new Set(usedSourceIndexes).size !== usedSourceIndexes.length) {
        errors.push("A source option is mapped more than once.");
        mappingErrors++;
      }

      if (declaredOrder[variant.answerIndex] !== source.answerIndex) {
        errors.push(
          "The correct answer mapping does not point to the original correct option."
        );
        mappingErrors++;
      }

      for (let i = 0; i < OPTION_COUNT; i++) {
        if (
          declaredOrder[i] >= 0 &&
          normalizeComparableText(variant.options[i]) !==
            normalizeComparableText(source.options[declaredOrder[i]])
        ) {
          errors.push(
            `Variant option ${LABELS[i]} does not match its declared source option.`
          );
          mappingErrors++;
        }

        if (
          declaredOrder[i] === -1 &&
          source.options.some(
            option =>
              normalizeComparableText(option) ===
              normalizeComparableText(variant.options[i])
          )
        ) {
          errors.push(
            `Generated distractor ${LABELS[i]} duplicates an original option.`
          );
          mappingErrors++;
        }
      }

      if (!declaredOrder.includes(-1)) {
        errors.push(
          "Distractor mutation was declared but no generated distractor is mapped."
        );
        mappingErrors++;
      }

      optionsConsistent = mappingValid && mappingErrors === 0;
    }
  }

  const explanationPreserved =
    normalizeComparableText(variant.explanation ?? "") ===
    normalizeComparableText(source?.explanation ?? "");

  if (
    !explanationPreserved &&
    !transformations.includes("explanation_rewrite")
  ) {
    errors.push(
      "Explanation changed without declaring an explanation rewrite."
    );
  }

  if (
    variant.originalQuestionId &&
    source?.id &&
    variant.originalQuestionId !== source.id
  ) {
    warnings.push(
      "Variant source ID differs from the source snapshot ID; verify the record mapping."
    );
  }

  if (
    transformations.includes("structural_collapse") ||
    transformations.includes("context_collapse")
  ) {
    warnings.push(
      "Question wording was supplied as a rewrite; semantic equivalence has not been independently verified."
    );
  }

  warnings.push(
    "Academic correctness and semantic equivalence require separate review; this validator cannot prove either."
  );

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checks: {
      sourceRecordValid: sourceCheck.valid,
      answerContentPreserved: answerPreserved,
      optionsConsistent,
      explanationPreserved,
      uniqueOptions:
        Array.isArray(variant.options) &&
        findDuplicateOptions(variant.options).length === 0,
      structuralEquivalenceIndependentlyVerified: false,
      academicAccuracyIndependentlyVerified: false
    }
  };
}

const FRAMES = [
  question =>
    `Select the option that correctly answers this question: ${question}`,

  question =>
    `Which of the following provides the correct answer? ${question}`,

  question =>
    `Choose the most accurate answer to the question below: ${question}`
];

/** Return the next sequence number for a source question. */
export function getNextVariantSequence(existingVariants, questionId) {
  if (!Array.isArray(existingVariants)) return 1;

  const matching = existingVariants.filter(
    variant =>
      variant &&
      String(variant.originalQuestionId ?? "") === String(questionId ?? "") &&
      Number.isInteger(variant.sequence) &&
      variant.sequence > 0
  );

  return (
    matching.reduce(
      (highest, variant) => Math.max(highest, variant.sequence),
      0
    ) + 1
  );
}

/** Count correct-answer positions for one source question. */
export function getAnswerPositionUsage(existingVariants, questionId) {
  const counts = [0, 0, 0, 0];

  if (!Array.isArray(existingVariants)) return counts;

  for (const variant of existingVariants) {
    if (
      !variant ||
      String(variant.originalQuestionId ?? "") !== String(questionId ?? "")
    ) {
      continue;
    }

    if (
      Number.isInteger(variant.answerIndex) &&
      variant.answerIndex >= 0 &&
      variant.answerIndex < OPTION_COUNT
    ) {
      counts[variant.answerIndex]++;
    }
  }

  return counts;
}

/**
 * Create an immutable preview variant.
 *
 * Optional config:
 * {
 *   rewriteType: "structural_collapse" | "context_collapse",
 *   questionRewrite: "..."
 * }
 *
 * Optional distractor mutation:
 * {
 *   distractorCandidates: [
 *     { sourceIndex: 1, text: "..." }
 *   ]
 * }
 *
 * Candidates must come from a trusted authoring/review process.
 */
export function createCollapseVariant(
  questionId,
  question,
  sequence = 1,
  config = {}
) {
  if (!isNonEmptyString(String(questionId ?? ""))) {
    throw new Error("A valid original question ID is required.");
  }

  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new Error("Variant sequence must be a positive integer.");
  }

  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Variant configuration must be an object.");
  }

  const sourceValidation = validateOriginalQuestion(question);

  if (!sourceValidation.valid) {
    throw new Error(
      "Original question failed validation: " +
      sourceValidation.errors.join(" ")
    );
  }

  const original = snapshotOriginal(question);

  const versionSeed = stableHash(
    `${questionId}:${original.question}:${sequence}`
  );

  let questionText = original.question;
  let rewriteTransformation = null;

  if (config.rewriteType !== undefined) {
    if (
      !["structural_collapse", "context_collapse"].includes(
        config.rewriteType
      )
    ) {
      throw new Error(
        "rewriteType must be structural_collapse or context_collapse."
      );
    }

    if (!isNonEmptyString(config.questionRewrite)) {
      throw new Error(
        "A non-empty questionRewrite is required for question rewrites."
      );
    }

    if (
      normalizeComparableText(config.questionRewrite) ===
      normalizeComparableText(original.question)
    ) {
      throw new Error(
        "The supplied rewrite is identical to the original question."
      );
    }

    questionText = config.questionRewrite.trim();
    rewriteTransformation = config.rewriteType;
  }

  const workingOptions = [...original.options];
  const sourceOrder = [0, 1, 2, 3];

  const candidates = config.distractorCandidates ?? [];

  if (!Array.isArray(candidates)) {
    throw new Error("distractorCandidates must be an array.");
  }

  if (candidates.length > 3) {
    throw new Error("At most three distractors can be replaced.");
  }

  const changedSources = new Set();

  for (const candidate of candidates) {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      !Number.isInteger(candidate.sourceIndex) ||
      !isNonEmptyString(candidate.text)
    ) {
      throw new Error(
        "Each distractor candidate needs a sourceIndex and non-empty text."
      );
    }

    const index = candidate.sourceIndex;

    if (
      index < 0 ||
      index >= OPTION_COUNT ||
      index === original.answerIndex
    ) {
      throw new Error(
        "The correct answer cannot be mutated; sourceIndex must identify a distractor."
      );
    }

    if (changedSources.has(index)) {
      throw new Error(
        "A distractor source index was supplied more than once."
      );
    }

    const normalizedCandidate = normalizeComparableText(candidate.text);

    if (
      original.options.some(
        option =>
          normalizeComparableText(option) === normalizedCandidate
      )
    ) {
      throw new Error(
        "A generated distractor duplicates an existing option."
      );
    }

    if (
      candidates.some(
        other =>
          other !== candidate &&
          normalizeComparableText(other?.text) === normalizedCandidate
      )
    ) {
      throw new Error(
        "Generated distractor candidates must be unique."
      );
    }

    changedSources.add(index);
    workingOptions[index] = candidate.text.trim();
    sourceOrder[index] = -1;
  }

  if (findDuplicateOptions(workingOptions).length) {
    throw new Error(
      "Distractor mutation would create duplicate options."
    );
  }

  const rotated = rotateOptions(
    workingOptions,
    original.answerIndex,
    versionSeed,
    sequence - 1
  );

  const mappedOrder = rotated.sourceOptionOrder.map(
    index => sourceOrder[index]
  );

  const transformations = ["answer_rotation"];

  if (rewriteTransformation) {
    transformations.push(rewriteTransformation);
  } else {
    transformations.push("presentation_wrapper");
  }

  if (candidates.length) {
    transformations.push("distractor_mutation");
  }

  const variantId =
    `ac_${stableHash(
      `${questionId}:${sequence}:${versionSeed}`
    ).toString(16)}`;

  const variant = {
    id: variantId,
    originalQuestionId: String(questionId),
    sequence,
    originalSnapshot: original,
    question: rewriteTransformation
      ? questionText
      : FRAMES[versionSeed % FRAMES.length](questionText),
    options: rotated.options,
    answerIndex: rotated.answerIndex,
    explanation: original.explanation,
    subject: original.subject,
    topic: original.topic,
    difficulty: original.difficulty,
    sourceType: original.sourceType,
    sourceDetails: original.sourceDetails,
    syllabusObjective: original.syllabusObjective,
    transformation: transformations,
    sourceOptionOrder: mappedOrder,
    originalAnswer: original.options[original.answerIndex],
    validation: null,
    createdAt: new Date().toISOString()
  };

  const validation = validateCollapseVariant(variant, original);

  if (!validation.valid) {
    throw new Error(
      "Generated variant failed integrity validation: " +
      validation.errors.join(" ")
    );
  }

  variant.validation = validation;

  return deepFreeze(variant);
}

/** Format a validated variant for copying or preview. */
export function formatVariantForCopy(variant) {
  const validation = validateCollapseVariant(variant);

  if (!validation.valid) {
    throw new Error(
      "Cannot copy an invalid variant: " +
      validation.errors.join(" ")
    );
  }

  return [
    variant.question,
    ...variant.options.map(
      (option, index) => `${LABELS[index]}. ${option}`
    ),
    `Correct answer: ${LABELS[variant.answerIndex]}. ${variant.options[variant.answerIndex]}`,
    variant.explanation
      ? `Explanation: ${variant.explanation}`
      : "",
    `Variant ID: ${variant.id}`,
    `Original question ID: ${variant.originalQuestionId}`
  ]
    .filter(Boolean)
    .join("\n");
}
