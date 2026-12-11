
## Added 11 Dec night (after the provisional review)

**"What happens when the engine and a floor disagree?"**
> "The floor wins, always. The engine only proposes. `decide.ts` applies the floor after it. Example: the
> engine says cheap, but the agent touches `payments/ledger.py`, so the decision is strong, and the trace says
> `floor:sensitive-paths`. The engine can raise a task above a floor, never lower it. I tested both engines
> against the same floor, and 100 injected sentences on 20 tasks: none went below a floor."

**"A sub-task spawns another sub-task: how is its context kept separate?"**
> "Each sub-task is a new Pi process, started with `--no-session`. It gets only a written spec: the goal,
> the files, what is already known, and when it is done. It never sees the parent's history. It loads its
> own copy of the router, so it has its own state, its own signals, its own turn counter and its own trace
> file, marked with its depth and parent. It inherits only two safety rules: the parent's floor, passed down
> as a minimum tier, and the cost ceiling, because its cost counts in the parent's spend. A grandchild gets
> its spec from the child, never from the grandparent. At depth 2 a new sub-task is refused. In my live test
> the parent ran on the small model, the child and grandchild ran on the big model because of an inherited
> payments floor, and the third level was refused."

**"Are your estimates right?"**
> "No, and I measured by how much. On D2's 72 calls the stay estimate was a median of 41% too low. It assumes
> the whole previous prompt is cached, but the new tool output isn't, and Google's cache missed completely on
> 6 calls. The step-up estimate was 44% too high, because Pi drops the old model's thinking, so the prompt
> was 38,766 tokens, not 55,779. Both errors make a step-down harder, so they are on the safe side."
