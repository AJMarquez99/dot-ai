<!-- BEGIN .ai-folder -->
<!-- .ai-version 1.4.0 -->

# context/

**Answers: the live working state / handoff.** Cross-session/LLM coordination & handoff state.
Regenerable — if it disappears, the next session rebuilds working state from the code and git history.

Distinct from `knowledge/` (durable truth, not disposable session state).

**Loading:** nearest layer only, and only when continuing prior work — skipped on a fresh start.
Not indexed.

## Version control

This is the **only** tracked folder whose contents are gitignored (see `.gitignore` here);
`_incoming/` is ignored whole.
The folder + this README are tracked; the working-state files inside are not. Distill at the end of
work — promote keepers to `knowledge/` or `lessons/`; the rest is disposable.

<!-- END .ai-folder -->
