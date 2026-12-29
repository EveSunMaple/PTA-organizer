// Display names match PTA's own zh-CN ProblemType.name mapping.
export const PROBLEM_TYPES = {
  TRUE_OR_FALSE: { label: "判断题", order: 10, family: "objective" },
  MULTIPLE_CHOICE: { label: "单选题", order: 20, family: "objective" },
  MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER: {
    label: "多选题",
    order: 30,
    family: "objective",
  },
  FILL_IN_THE_BLANK: { label: "填空题", order: 40, family: "objective" },
  FILL_IN_THE_BLANK_FOR_PROGRAMMING: {
    label: "程序填空题",
    order: 50,
    family: "objective",
  },
  CHOICE_BLANK: { label: "完型题", order: 60, family: "objective" },
  CODE_COMPLETION: { label: "函数题", order: 70, family: "coding" },
  PROGRAMMING: { label: "编程题", order: 80, family: "coding" },
  SQL_PROGRAMMING: { label: "SQL编程题", order: 90, family: "coding" },
  MULTIPLE_FILE: { label: "多文件编程题", order: 100, family: "coding" },
  SUBJECTIVE: { label: "主观题", order: 110, family: "essay" },
  SCRATCH: { label: "图形化编程题", order: 120, family: "coding" },
  NO_PROBLEM_TYPE: { label: "其他题型", order: 999, family: "other" },
};

export function typeInfo(type) {
  return (
    PROBLEM_TYPES[type] ?? {
      label: String(type || "其他题型").replaceAll("_", " "),
      order: 500,
      family: "other",
    }
  );
}

export function typeLabel(type) {
  return typeInfo(type).label;
}

export function sortTypes(types) {
  return [...new Set(types)].sort((a, b) => {
    const ao = typeInfo(a).order;
    const bo = typeInfo(b).order;
    return ao - bo || String(a).localeCompare(String(b));
  });
}

export function sortProblemsByLabel(problems) {
  return [...problems].sort((a, b) =>
    String(a.label ?? "").localeCompare(String(b.label ?? ""), "zh-CN", {
      numeric: true,
      sensitivity: "base",
    }),
  );
}
