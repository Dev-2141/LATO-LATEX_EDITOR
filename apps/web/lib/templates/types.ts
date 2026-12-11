export type Template = {
  id: string;
  name: string;
  description: string;
  category: string;
  engine: "pdflatex" | "xelatex" | "lualatex";
  main: string;
  order: number;
  files: { path: string; content: string }[];
};
