----------------------------- MODULE ZoteroSend -----------------------------
EXTENDS Integers, FiniteSets

CONSTANTS
    MaxMarks,
    MaxRefusals,
    MaxOthers,
    RecordsReplacement,
    ComparesLast

VARIABLES
    filed,
    marks,
    child,
    kept,
    record,
    held,
    copies,
    others,
    call,
    last,
    refusals

paper == <<filed, marks, child, kept>>
vars == <<paper, record, held, copies, others, call, last, refusals>>

Unsent == [kind |-> "none", done |-> {}, replacement |-> {}, owesName |-> FALSE]

Steps == {"fields", "pdf"} \cup (IF child THEN {"child"} ELSE {})
Owed ==
    CASE record.kind = "none" -> {}
      [] record.kind = "standalone" -> {"pdf"} \ record.done
      [] record.kind = "item" -> Steps \ record.done

After(sent, isLast) ==
    IF sent.kind = "item" /\ "fields" \notin sent.done THEN "fields"
    ELSE IF "pdf" \notin sent.done THEN "pdf"
    ELSE IF sent.kind = "item" /\ child /\ "child" \notin sent.done THEN "child"
    ELSE IF sent.owesName THEN "name"
    ELSE IF isLast \/ ~ComparesLast THEN "leave"
    ELSE "compare"

OwesPdf(sent) == [sent EXCEPT !.done = @ \ {"pdf"}]

Copy(from) == [id |-> copies + 1, marks |-> marks, from |-> from]

Init ==
    /\ filed = TRUE
    /\ marks = 1
    /\ child \in BOOLEAN
    /\ kept \in BOOLEAN
    /\ record = Unsent
    /\ held \in {{}, {[id |-> 0, marks |-> 0, from |-> "owner"]}}
    /\ copies = 0
    /\ others = 0
    /\ call = "none"
    /\ last = FALSE
    /\ refusals = 0

Send ==
    /\ filed
    /\ call = "none"
    /\ \/ /\ record.kind = "none"
          /\ call' = "import"
       \/ /\ record.kind = "item"
          /\ Owed # {}
          /\ call' = After(record, FALSE)
    /\ UNCHANGED <<paper, record, held, copies, others, last, refusals>>

SendPdfOnly ==
    /\ filed
    /\ call = "none"
    /\ last' = TRUE
    /\ \/ /\ record.kind = "none"
          /\ ~child
          /\ call' = "standalone"
          /\ UNCHANGED record
       \/ /\ record.kind = "standalone"
          /\ record.owesName \/ Owed # {}
          /\ record' = IF ComparesLast THEN OwesPdf(record) ELSE record
          /\ call' = After(record', TRUE)
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

Import ==
    /\ call = "import"
    /\ record' = [Unsent EXCEPT !.kind = "item"]
    /\ call' = "fields"
    /\ UNCHANGED <<paper, held, copies, others, last, refusals>>

Completes(sent, step) ==
    /\ record' = [sent EXCEPT !.done = @ \cup {step}]
    /\ call' = After(record', last)

Filed(sent) ==
    IF sent.kind = "standalone"
    THEN {[sent EXCEPT !.owesName = inCollection] : inCollection \in BOOLEAN}
    ELSE {sent}

WriteStep ==
    /\ call \in {"fields", "child"}
    /\ Completes(record, call)
    /\ UNCHANGED <<paper, held, copies, others, last, refusals>>

Pair == {c \in held : \E r \in record.replacement : c.id \in {r.attached, r.replaced}}

Superfluous(r) ==
    LET attached == CHOOSE c \in held : c.id = r.attached
        replaced == CHOOSE c \in held : c.id = r.replaced
    IN IF replaced.marks > attached.marks THEN attached ELSE replaced

Attach ==
    /\ call = "pdf"
    /\ record.replacement = {}
    /\ Cardinality(held) <= 1
    /\ \A c \in held : c.marks < marks
    /\ held' = held \cup {Copy("bucket")}
    /\ copies' = copies + 1
    /\ \E sent \in Filed(record) :
        IF held = {}
        THEN Completes(sent, "pdf")
        ELSE /\ record' = [sent EXCEPT !.replacement =
                    {[attached |-> copies + 1, replaced |-> c.id] : c \in held}]
             /\ call' = "trash"
    /\ UNCHANGED <<paper, others, last, refusals>>

KeepZoteroCopy ==
    /\ call = "pdf"
    /\ record.replacement = {}
    /\ \E c \in held : held = {c} /\ c.marks >= marks
    /\ Completes(record, "pdf")
    /\ UNCHANGED <<paper, held, copies, others, last, refusals>>

RefuseSeveral ==
    /\ call = "pdf"
    /\ record.replacement = {}
    /\ Cardinality(held) > 1
    /\ call' = "none"
    /\ last' = FALSE
    /\ UNCHANGED <<paper, record, held, copies, others, refusals>>

ResumeReplacement ==
    /\ call = "pdf"
    /\ record.replacement # {}
    /\ IF Cardinality(Pair) = 2
       THEN /\ call' = "trash"
            /\ UNCHANGED record
       ELSE /\ record' \in Filed([record EXCEPT !.replacement = {}])
            /\ UNCHANGED call
    /\ UNCHANGED <<paper, held, copies, others, last, refusals>>

Trash ==
    /\ call = "trash"
    /\ held' = held \ {Superfluous(r) : r \in record.replacement}
    /\ record' \in Filed([record EXCEPT !.replacement = {}])
    /\ call' = "pdf"
    /\ UNCHANGED <<paper, copies, others, last, refusals>>

AttachStandalone ==
    /\ call = "standalone"
    /\ held' = {Copy("bucket")}
    /\ copies' = copies + 1
    /\ \E sent \in Filed([Unsent EXCEPT !.kind = "standalone"]) : Completes(sent, "pdf")
    /\ UNCHANGED <<paper, others, last, refusals>>

Compare ==
    /\ call = "compare"
    /\ last' = TRUE
    /\ record' = OwesPdf(record)
    /\ call' = "pdf"
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

ReadName ==
    /\ call = "name"
    /\ record' = [record EXCEPT !.owesName = FALSE]
    /\ call' = "leave"
    /\ UNCHANGED <<paper, held, copies, others, last, refusals>>

Leave ==
    /\ call = "leave"
    /\ filed' = kept
    /\ call' = "none"
    /\ last' = FALSE
    /\ UNCHANGED <<marks, child, kept, record, held, copies, others, refusals>>

ZoteroRefuses ==
    /\ call \notin {"none", "compare", "leave"}
    /\ refusals < MaxRefusals
    /\ refusals' = refusals + 1
    /\ call' = "none"
    /\ last' = FALSE
    /\ record' = IF RecordsReplacement THEN record ELSE [record EXCEPT !.replacement = {}]
    /\ UNCHANGED <<paper, held, copies, others>>

OwnerMarks ==
    /\ filed
    /\ call \in {"none", "compare"}
    /\ marks < MaxMarks
    /\ marks' = marks + 1
    /\ UNCHANGED <<filed, child, kept, record, held, copies, others, call, last, refusals>>

OwnerActs ==
    /\ filed
    /\ call = "none"
    /\ \/ /\ ~child
          /\ child' = TRUE
          /\ UNCHANGED <<held, copies, others>>
       \/ /\ \E c \in held :
                \/ held' = held \ {c}
                \/ /\ c.marks < MaxMarks
                   /\ held' = (held \ {c}) \cup {[c EXCEPT !.marks = @ + 1]}
          /\ UNCHANGED <<child, copies, others>>
       \/ /\ record.kind = "item"
          /\ others < MaxOthers
          /\ others' = others + 1
          /\ copies' = copies + 1
          /\ held' = held \cup {Copy("owner")}
          /\ UNCHANGED child
    /\ UNCHANGED <<filed, marks, kept, record, call, last, refusals>>

Proceed ==
    \/ Import
    \/ WriteStep
    \/ Attach
    \/ KeepZoteroCopy
    \/ RefuseSeveral
    \/ ResumeReplacement
    \/ Trash
    \/ AttachStandalone
    \/ Compare
    \/ ReadName
    \/ Leave

Next == Send \/ SendPdfOnly \/ Proceed \/ ZoteroRefuses \/ OwnerMarks \/ OwnerActs

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(Send)
    /\ WF_vars(SendPdfOnly)
    /\ WF_vars(Proceed)

LeavesOnlyWhenNothingIsOwed ==
    ~filed => Owed = {} /\ ~record.owesName /\ record.replacement = {}

OneStandalone ==
    record.kind = "standalone" => Cardinality(held) <= 1 + Cardinality(record.replacement)

AttachesBesideAtMostOne ==
    [][Attach => Cardinality(held) <= 1]_vars

TrashKeepsTheMarks ==
    [][Trash => \A c \in held \ held' : \E d \in held' : d.marks >= c.marks]_vars

PdfStepLeavesOneWithTheMarks ==
    [][Owed # {} /\ "pdf" \in Owed /\ "pdf" \in record'.done =>
        \E c \in held' : held' = {c} /\ c.marks >= marks]_vars

LeavesWithTheMarks ==
    [][Leave => \E c \in held : held = {c} /\ c.marks >= marks]_vars

OwedStepsEnd ==
    Owed # {} ~> (Owed = {} \/ others > 0)

OwedNameEnds ==
    record.owesName ~> ~record.owesName

=============================================================================
