# Rules for generating qbank questions

Read these two skills first and follow their question-writing rules. Ignore their input,
Supabase and curriculum sections.

- `~/.claude/skills/gen-questions/SKILL.md`: from "Difficulty standard" up to "Step 3",
  including "Adversarial self-review", and "Calibration exemplars".
- `~/.claude/skills/gen-questions-2/SKILL.md`: the three non-negotiable rules,
  "Difficulty standard" and "Quality checks". No single-step items at all.

Difficulty target: 50-60% of well-prepared students correct. Write the solve path before
the options. Distractors must be things a good student would seriously consider.

## For the qbank

- Objectives come from `python3 scripts/qbank.py pick N`, which works down the documents in order
  (General Practice from upper respiratory symptoms, Medicine, Surgery, then the rest). Write 3
  questions for each, each from a different angle, and finish one objective before the next.
- Difficulty comes from specific knowledge: make all five options the same kind of thing (five
  drugs, five cells, five management steps), so the answer cannot be picked as the most sensible.
- Five options, A-E. The explanation starts with the numbered solve path and names options
  by their content, never by letter, because the script shuffles them.
- `data` holds: system (the rotation), kind, stem, options, answer, explanation, tags
  (including depth-2 or depth-3 and est-NNpct), sources.
- Look up current Australian guidance for management and investigation questions only,
  and record it in sources.

## Blind check

The checker sees stems and options only. For each it reports its answer, whether exactly
one option is defensible, any serious error, `steps` (reasoning steps it needed) and
`est_pct` (share of well-prepared Year 4 students likely to be correct). A question is
dropped if the answer differs, two options are defensible, there is an error, it takes
fewer than 2 steps, or `est_pct` is above 75.
