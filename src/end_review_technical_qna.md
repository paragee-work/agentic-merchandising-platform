# End Review Technical Q&A Prep

Use these as speaking answers. Keep the tone honest: explain what is implemented, what it improves, and what can still be improved.

## AI Assistant And Genie Flow

### 1. What is the high-level architecture of the AI assistant?

The assistant has three main parts. The frontend captures the user question and current dashboard context. The backend agent interprets the question, decides whether it needs data, and prepares a clear request for Genie. Genie handles the analytics query side, returns SQL, rows, and an answer, and then the agent formats the final response for the user.

So it is not just a standalone chatbot. It is connected to the dashboard state, the agent layer, and the Databricks Genie layer.

### 2. What role does Genie play?

Genie is used as the data-query layer. The agent does not directly write every SQL query itself in the UI. Instead, it sends a structured natural-language question to Genie with the right table, metric, period, and scope. Genie generates and executes the SQL, then returns the result.

The assistant layer is responsible for routing, adding guardrails, using dashboard context, and presenting the result clearly.

### 3. Why not rely only on prompt engineering?

Prompting alone is not enough because the model can still misunderstand the current page, selected filter, metric, or time period. The improvement was to pass better structured context and add rules around scope, period, and table usage.

In simple terms, we improved the input and routing, not just the wording of the prompt.

### 4. How does the assistant use dashboard context?

The frontend collects context such as the current page, selected filters, active period, comparison, and in some workflows the open promo UI state. That context is sent with the user question so the backend can answer based on what the user is actually looking at.

For promo UI specifically, the promo component exposes assistant context through `getAssistantContext()`, and the chatbot includes that context when the question is about the current promo screen.

### 5. What are AI guardrails in this project?

Guardrails are checks and instructions that keep the assistant aligned with the correct scope. For example, risk and performance questions should use actual historical data, not forward-looking promo recommendation data. Period handling also matters, such as year-to-date versus complete-week windows.

The purpose is to reduce answers that sound fluent but are based on the wrong source or wrong time period.

### 6. What can still go wrong with the AI assistant?

The main risk is context mismatch. If the question is ambiguous or if the wrong context is inherited, the assistant can answer at the wrong scope. Another risk is that a generated answer may sound confident even when the source data or period is not what the user intended.

Future improvements should include more regression test questions, stronger clarification behavior, and better validation before final answers are shown.

## Dynamic Progress Messages

### 7. Are the progress messages actually dynamic?

Yes, in the merged `src_13_7` version they are dynamic and streamed. The frontend calls `/api/genie/stream`. The backend starts the real agent and Genie work in one thread, and in parallel it generates short question-aware progress labels.

Those labels are streamed to the frontend as `status` events. When the final answer is ready, the backend sends a `final` event.

### 8. Are the progress messages different for different questions?

Yes. The progress-label generation uses the user's actual question. For example, a promo or NCRC question can produce promo-related statuses, while a risk question can produce risk-related statuses.

There is also fallback logic. If the small progress-label model fails, the backend falls back to rule-based labels using keywords such as promo, NCRC, YTD, fiscal week, risk, decline, top, bottom, sales, units, AGP, or margin.

### 9. Are these messages exact backend steps?

Not exactly. They are live-streamed user-facing status labels, not exact internal trace events. They do not expose chain-of-thought, SQL, system prompts, or hidden reasoning.

The correct way to explain it is: the messages are dynamic and streamed during the request, but they are safe UX status labels rather than a literal log of every internal backend step.

### 10. How did progress messaging improve the assistant experience?

Before, a long Genie or assistant response could look like the system was stuck. With streaming status messages, the user gets immediate feedback that the request is active. This improves perceived responsiveness, especially for questions that take time because Genie has to query data and the agent has to format the final answer.

### 11. How could progress messages be improved further?

A stronger version would combine the current question-aware labels with actual backend lifecycle events. For example, the UI could show when context is prepared, when Genie starts, when rows are returned, and when the final answer is being formatted.

That would make the progress UI both dynamic and trace-backed.

## Observability And Logging

### 12. What observability exists today?

The backend writes structured JSON logs for assistant and Genie requests. It logs request start, model-call completion, Genie request preparation, Genie call start, Genie completion or failure, and total request completion.

The Genie timing is also split into start-conversation time, processing or polling time, query-result fetch time, and total Genie time.

### 13. Why is this logging useful?

It helps identify where time is being spent. Without logs, it is hard to tell whether latency is coming from the OpenAI model call, Genie processing, result fetching, or final response formatting.

It also gives evidence for future optimization instead of relying on assumptions.

### 14. Is current observability full distributed tracing?

No. It is useful structured backend logging, but not full distributed tracing. It does not yet trace every frontend state, every context-building step, and every internal backend stage as connected spans.

The future improvement would be to add trace IDs across frontend, backend agent, Genie call, and final rendering.

### 15. If asked how you would improve observability, what should you say?

I would add more granular tracing around context preparation, prompt enrichment, Genie call start and completion, result parsing, final answer generation, and frontend render time. I would also expose these as dashboard metrics so we can see slow question types over time.

## Promo UI And Recommendations

### 16. What was the promo UI contribution technically?

The promo UI brings together NCRC-level rows, week or period controls, tactic candidates, cost ladder details, promo history, and projected metrics. The technical work is about making those pieces visible in one workflow so the user can compare recommendation options.

It is not just a static display. It depends on backend data, selected plan state, filters, and the current promo UI context.

### 17. How does the promo UI connect to the AI assistant?

The promo component exposes the current promo-planning state through an assistant context function. When the user asks about the current promo screen, the chatbot sends that state along with the question.

This lets the assistant answer about the open promo workflow instead of treating the question as a generic dashboard question.

### 18. Why is promo context important for AI answers?

Promo questions often depend on what is currently selected: selected vendor, selected NCRC, selected tactic, selected week or period, and selected optimization view. Without that context, the assistant may answer generally but miss what the user is actually asking about.

### 19. How could the promo recommendation experience be improved technically?

I would improve it in three ways. First, add stronger validation when promo metrics are missing. Second, make comparison logic clearer, such as highlighting the trade-off between sales, units, AGP, margin, and cost. Third, connect the assistant more deeply to the selected tactic so it can explain why one tactic is better than another for the current context.

## Data And Mapping

### 20. What was technically hard about replacing masked hierarchy data?

The hard part was not just replacing names. The hierarchy had to remain consistent across department, category, class, brand, and item levels. Existing IDs and relationships also had to be preserved so downstream joins, filters, and pages continued to work.

### 21. Why preserve IDs if display names changed?

IDs are part of the technical contract between tables, backend logic, and frontend filters. If IDs change casually, joins and drilldowns can break. Preserving IDs while updating readable values lets the platform become easier to understand without breaking existing dependencies.

### 22. How would you validate the mapping work?

I would validate that every item maps to one expected brand, class, category, and department. I would also check for missing values, duplicate mappings, old masked labels that still remain, and downstream pages that may still be reading stale fields.

### 23. How would you improve the data pipeline further?

I would centralize mapping generation and validation instead of relying on manual checks. A good next step would be automated mapping audits that run after every data refresh and report hierarchy breaks before the dashboard is used.

## Scaling And Future Improvements

### 24. How would you make this assistant more production-ready?

I would add an evaluation set of common questions with expected behavior. Each test should check whether the assistant picks the right source, time period, hierarchy level, and answer format. That would make future prompt or routing changes safer.

### 25. How would this scale if more dashboard pages are added?

Each page should expose context in a common structure instead of custom one-off strings. Then the assistant can understand new pages in the same way: page name, selected entity, active filters, visible metrics, and current workflow state.

### 26. What is the biggest remaining technical risk?

The biggest risk is silent mismatch: the assistant answers using the wrong scope, wrong period, or wrong source, but the answer still sounds polished. This is why guardrails, logging, and evaluation tests are important.

### 27. What would you prioritize next?

I would prioritize three things: automated AI regression tests, deeper tracing across the request lifecycle, and stronger fallback behavior for ambiguous questions. After that, I would improve promo-specific explanation quality using the selected tactic and selected metric context.

## Short Answers For Rapid Questions

### Is progress messaging dynamic?

Yes. In `src_13_7`, it uses `/api/genie/stream` and streams question-aware status labels while the final answer is being prepared.

### Is it actual chain-of-thought?

No. It is safe status copy only. It does not expose reasoning, prompts, SQL, or hidden steps.

### Is observability already implemented?

Yes, structured backend performance logging exists. But full end-to-end distributed tracing is still a future improvement.

### What is the main AI improvement?

The assistant became more context-aware and guarded. It uses dashboard context, routing rules, and source constraints instead of relying only on generic prompt wording.

### What is the main technical learning?

In a connected analytics platform, data, APIs, UI state, and AI context all affect each other. A good change has to work across the whole flow, not just one screen.
