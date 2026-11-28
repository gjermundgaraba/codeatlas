# Originals

Where the techniques and tools in codeatlas come from.

## Facts (`atlas analyze`)

- [Aider repo map](https://aider.chat/docs/repomap.html): ranking files and symbols with PageRank over a code graph. Source of `facts/repo-map.md`.
- [code-maat](https://github.com/adamtornhill/code-maat) and [*Your Code as a Crime Scene*](https://pragprog.com/titles/atcrime2/your-code-as-a-crime-scene-second-edition/) (Adam Tornhill): hotspots, change coupling and ownership from git history. `git_signals.py` reimplements `revisions`, `coupling` and `entity-ownership` without the JVM.
- [Nagappan et al., ICSE 2008](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-2008-11.pdf): organizational metrics such as ownership predicted failures better than code metrics. Why ownership is in the facts.
- [Leiden algorithm](https://www.nature.com/articles/s41598-019-41695-z) (Traag et al. 2019), via [leidenalg](https://github.com/vtraag/leidenalg): clustering the import and co-change graphs to spot where folders and coupling disagree.
- [Lutellier et al., TSE 2018](https://jgarcia.ics.uci.edu/wp-content/uploads/lutellier_tse_2017.pdf): architecture recovery depends mostly on accurate dependencies. Why the CLI computes the graph and the model only names it.
- [TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API): JS/TS imports, declarations and references.

## Architecture model

- [C4 model](https://c4model.com) (Simon Brown): context, container, component and deployment levels, each with its own source of truth ([FAQ](https://c4model.com/diagrams/faq)).
- [Simon Brown on C4 and AI](https://www.software-architecture-gathering.com/when-good-looking-diagrams-arent-good-enough-simon-brown-on-c4-ai-and-software-architecture): have the LLM write a validated model, not draw diagrams.
- [LikeC4](https://likec4.dev): the model language, validator and viewer (chosen over [Structurizr](https://structurizr.com) to avoid a JVM).
- [Murphy, Notkin and Sullivan, "Software Reflexion Models", FSE 1995](https://dl.acm.org/doi/10.1145/222124.222136) and Koschke and Simon, "Hierarchical Reflexion Models" (WCRE 2003): convergences, divergences and absences between a declared model and the code, with parent relations allowing the ones below. `atlas reflexion`.
- [R2ABench](https://arxiv.org/abs/2604.06683): invented edges are the main failure of LLM architecture diagrams. Why every model edge needs evidence.

## Guide, wiki and walkthroughs

- [ARCHITECTURE.md](https://matklad.github.io/2021/02/06/ARCHITECTURE.md.html) (matklad): the style of the guide.
- [DeepWiki](https://deepwiki.com) and [Google Code Wiki](https://codewiki.google): generated module wikis, the model for the wiki.
- [LangChain OpenWiki grounded claims](https://www.langchain.com/blog/self-correcting-memory-openwiki): claims tied to line ranges and re-checked only when their evidence changes. The model for citations and `atlas refresh`.
- [DocAgent](https://aclanthology.org/2025.acl-demo.44/): documenting in dependency order improves truthfulness. Why mappers run in waves.
- [Simon Willison, linear walkthroughs](https://simonwillison.net/guides/agentic-engineering-patterns/linear-walkthroughs): snippets pulled from files, never retyped. Why walkthrough nodes carry `expect` strings.
- [Geoffrey Litt, "Understanding is the new bottleneck"](https://www.geoffreylitt.com/2026/07/02/understanding-is-the-new-bottleneck): background, then intuition, then detail, then a quiz. The walkthrough layout.
- [CodeTour](https://github.com/microsoft/codetour): step-by-step tours through code.

## Agent files

- [AGENTS.md](https://agents.md): the convention.
- [Gloaguen et al.](https://arxiv.org/abs/2602.11988): generated context files don't help and cost more; hand-written, specific ones do. Why the brief keeps files minimal.
- [Vercel: AGENTS.md vs skills](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals): always-loaded context beats optional skills.
- [Agent Skills](https://agentskills.io): the `SKILL.md` format used for the codebase-atlas skill.

## Evaluation

- [SWD-Bench](https://arxiv.org/abs/2604.06793): judge docs by whether an agent can locate and implement changes with them. The localization eval.
- [SWE-bench](https://www.swebench.com): real issues and their fixes as tasks.
- [CodeWikiBench](https://aclanthology.org/2026.findings-acl.288): rubric-based wiki evaluation, the alternative SWD-Bench is contrasted with.
