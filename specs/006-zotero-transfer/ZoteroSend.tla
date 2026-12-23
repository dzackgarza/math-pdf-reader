----------------------------- MODULE ZoteroSend -----------------------------
EXTENDS Integers, FiniteSets

CONSTANTS
    MaxMarks,
    MaxRefusals,
    MaxOthers,
    RecordsReplacement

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
    refusals

paper == <<filed, marks, child, kept>>
vars == <<paper, record, held, copies, others, call, refusals>>

Unsent == [kind |-> "none", done |-> {}, replacement |-> {}, owesName |-> FALSE]

Steps == {"fields", "pdf"} \cup (IF child THEN {"child"} ELSE {})
Owed == IF record.kind = "item" THEN Steps \ record.done ELSE {}

NextCall(done) ==
    CASE "fields" \notin done -> "fields"
      [] "pdf" \notin done -> "pdf"
      [] child /\ "child" \notin done -> "child"
      [] OTHER -> "leave"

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
    /\ refusals = 0

Send ==
    /\ filed
    /\ call = "none"
    /\ \/ /\ record.kind = "none"
          /\ call' = "import"
       \/ /\ Owed # {}
          /\ call' = NextCall(record.done)
    /\ UNCHANGED <<paper, record, held, copies, others, refusals>>

SendPdfOnly ==
    /\ filed
    /\ call = "none"
    /\ \/ /\ record.kind = "none"
          /\ ~child
          /\ call' = "standalone"
       \/ /\ record.owesName
          /\ call' = "name"
    /\ UNCHANGED <<paper, record, held, copies, others, refusals>>

Import ==
    /\ call = "import"
    /\ record' = [Unsent EXCEPT !.kind = "item"]
    /\ call' = "fields"
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

Completes(step) ==
    /\ record' = [record EXCEPT !.done = @ \cup {step}]
    /\ call' = NextCall(record.done \cup {step})

WriteStep ==
    /\ call \in {"fields", "child"}
    /\ Completes(call)
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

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
    /\ IF held = {}
       THEN Completes("pdf")
       ELSE /\ record' = [record EXCEPT !.replacement =
                    {[attached |-> copies + 1, replaced |-> c.id] : c \in held}]
            /\ call' = "trash"
    /\ UNCHANGED <<paper, others, refusals>>

KeepZoteroCopy ==
    /\ call = "pdf"
    /\ record.replacement = {}
    /\ \E c \in held : held = {c} /\ c.marks >= marks
    /\ Completes("pdf")
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

RefuseSeveral ==
    /\ call = "pdf"
    /\ record.replacement = {}
    /\ Cardinality(held) > 1
    /\ call' = "none"
    /\ UNCHANGED <<paper, record, held, copies, others, refusals>>

ResumeReplacement ==
    /\ call = "pdf"
    /\ record.replacement # {}
    /\ IF Cardinality(Pair) = 2
       THEN /\ call' = "trash"
            /\ UNCHANGED record
       ELSE /\ record' = [record EXCEPT !.replacement = {}]
            /\ UNCHANGED call
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

Trash ==
    /\ call = "trash"
    /\ held' = held \ {Superfluous(r) : r \in record.replacement}
    /\ record' = [record EXCEPT !.replacement = {}]
    /\ call' = "pdf"
    /\ UNCHANGED <<paper, copies, others, refusals>>

AttachStandalone ==
    /\ call = "standalone"
    /\ held' = {Copy("bucket")}
    /\ copies' = copies + 1
    /\ \E inCollection \in BOOLEAN :
        /\ record' = [kind |-> "standalone", done |-> {"pdf"}, replacement |-> {},
                      owesName |-> inCollection]
        /\ call' = IF inCollection THEN "name" ELSE "leave"
    /\ UNCHANGED <<paper, others, refusals>>

ReadName ==
    /\ call = "name"
    /\ record' = [record EXCEPT !.owesName = FALSE]
    /\ call' = "leave"
    /\ UNCHANGED <<paper, held, copies, others, refusals>>

Leave ==
    /\ call = "leave"
    /\ filed' = kept
    /\ call' = "none"
    /\ UNCHANGED <<marks, child, kept, record, held, copies, others, refusals>>

ZoteroRefuses ==
    /\ call \notin {"none", "leave"}
    /\ refusals < MaxRefusals
    /\ refusals' = refusals + 1
    /\ call' = "none"
    /\ record' = IF RecordsReplacement THEN record ELSE [record EXCEPT !.replacement = {}]
    /\ UNCHANGED <<paper, held, copies, others>>

OwnerActs ==
    /\ filed
    /\ call = "none"
    /\ \/ /\ marks < MaxMarks
          /\ marks' = marks + 1
          /\ UNCHANGED <<child, held, copies, others>>
       \/ /\ ~child
          /\ child' = TRUE
          /\ UNCHANGED <<marks, held, copies, others>>
       \/ /\ \E c \in held :
                \/ held' = held \ {c}
                \/ /\ c.marks < MaxMarks
                   /\ held' = (held \ {c}) \cup {[c EXCEPT !.marks = @ + 1]}
          /\ UNCHANGED <<marks, child, copies, others>>
       \/ /\ record.kind = "item"
          /\ others < MaxOthers
          /\ others' = others + 1
          /\ copies' = copies + 1
          /\ held' = held \cup {Copy("owner")}
          /\ UNCHANGED <<marks, child>>
    /\ UNCHANGED <<filed, kept, record, call, refusals>>

Proceed ==
    \/ Import
    \/ WriteStep
    \/ Attach
    \/ KeepZoteroCopy
    \/ RefuseSeveral
    \/ ResumeReplacement
    \/ Trash
    \/ AttachStandalone
    \/ ReadName
    \/ Leave

Next == Send \/ SendPdfOnly \/ Proceed \/ ZoteroRefuses \/ OwnerActs

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(Send)
    /\ WF_vars(SendPdfOnly)
    /\ WF_vars(Proceed)

LeavesOnlyWhenNothingIsOwed ==
    ~filed => Owed = {} /\ ~record.owesName /\ record.replacement = {}

OneStandalone ==
    record.kind = "standalone" => Cardinality(held) <= 1

AttachesBesideAtMostOne ==
    [][Attach => Cardinality(held) <= 1]_vars

TrashKeepsTheMarks ==
    [][Trash => \A c \in held \ held' : \E d \in held' : d.marks >= c.marks]_vars

PdfStepLeavesOneWithTheMarks ==
    [][Owed # {} /\ "pdf" \in Owed /\ "pdf" \in record'.done =>
        \E c \in held' : held' = {c} /\ c.marks >= marks]_vars

OwedStepsEnd ==
    Owed # {} ~> (Owed = {} \/ others > 0)

OwedNameEnds ==
    record.owesName ~> ~record.owesName

=============================================================================
