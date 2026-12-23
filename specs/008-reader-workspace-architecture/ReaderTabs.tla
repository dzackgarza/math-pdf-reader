----------------------------- MODULE ReaderTabs -----------------------------
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    Keys,
    MaxOpenings,
    FailureNamesOpening,
    WaitsForClose,
    PlacesByNeighbour

VARIABLES
    order,
    state,
    opening,
    record,
    requests,
    settling,
    manager,
    documents,
    closing,
    openings

vars == <<order, state, opening, record, requests, settling, manager, documents, closing, openings>>

Elements(s) == {s[i] : i \in DOMAIN s}
Without(s, k) == SelectSeq(s, LAMBDA other : other # k)
Position(s, k) == CHOOSE i \in DOMAIN s : s[i] = k
Smallest(S) == CHOOSE i \in S : \A j \in S : i <= j
Insert(s, i, k) == SubSeq(s, 1, i - 1) \o <<k>> \o SubSeq(s, i, Len(s))

Open == {k \in Keys : state[k] = "open"}

Current(r) ==
    /\ state[r.key] \in {"loading", "open"}
    /\ opening[r.key] = r.opening

Later(k) ==
    {i \in DOMAIN manager :
        /\ manager[i] \in Open
        /\ Position(order, manager[i]) > Position(order, k)}

Placed(k) ==
    IF PlacesByNeighbour /\ Later(k) # {}
    THEN Insert(manager, Smallest(Later(k)), k)
    ELSE Append(manager, k)

Follow(s) ==
    LET live == SelectSeq(s, LAMBDA k : k \in Open)
        slot(i) == Cardinality({j \in 1..i : order[j] \in Open})
    IN [i \in DOMAIN order |-> IF order[i] \in Open THEN live[slot(i)] ELSE order[i]]

Arrangements(S) ==
    {s \in UNION {[1..n -> S] : n \in 0..Cardinality(S)} :
        \A i, j \in DOMAIN s : i # j => s[i] # s[j]}

Init ==
    /\ order \in Arrangements(Keys)
    /\ state = [k \in Keys |-> IF k \in Elements(order) THEN "sleeping" ELSE "none"]
    /\ opening = [k \in Keys |-> 0]
    /\ record = [k \in Keys |-> 0]
    /\ requests = {}
    /\ settling = {}
    /\ manager = <<>>
    /\ documents = [k \in Keys |-> "none"]
    /\ closing = [k \in Keys |-> FALSE]
    /\ openings = 0

Begin(k) ==
    /\ openings < MaxOpenings
    /\ openings' = openings + 1
    /\ state' = [state EXCEPT ![k] = "loading"]
    /\ opening' = [opening EXCEPT ![k] = openings + 1]
    /\ requests' = requests \cup {[key |-> k, opening |-> openings + 1, stage |-> "fetching"]}

Ask(k) ==
    /\ state[k] = "none"
    /\ Begin(k)
    /\ order' = Append(order, k)
    /\ record' = [record EXCEPT ![k] = openings + 1]
    /\ UNCHANGED <<settling, manager, documents, closing>>

Wake(k) ==
    /\ state[k] = "sleeping"
    /\ Begin(k)
    /\ UNCHANGED <<order, record, settling, manager, documents, closing>>

ReleaseDocument(k) ==
    \/ /\ documents[k] \in {"loading", "loaded"}
       /\ closing' = [closing EXCEPT ![k] = TRUE]
       /\ UNCHANGED <<manager, documents>>
    \/ /\ documents[k] = "error"
       /\ manager' = Without(manager, k)
       /\ documents' = [documents EXCEPT ![k] = "none"]
       /\ UNCHANGED closing

Release(k) ==
    IF state[k] = "open" \/ documents[k] = "error"
    THEN ReleaseDocument(k)
    ELSE UNCHANGED <<manager, documents, closing>>

Reload(k) ==
    /\ state[k] = "open"
    /\ Release(k)
    /\ Begin(k)
    /\ UNCHANGED <<order, record, settling>>

Settle(k) ==
    /\ state[k] # "none"
    /\ \E kind \in {"sleep", "close"} :
        /\ kind = "sleep" => state[k] = "open"
        /\ settling' = settling \cup
            {[key |-> k, record |-> record[k], opening |-> opening[k], kind |-> kind]}
        /\ settling' # settling
    /\ UNCHANGED <<order, state, opening, record, requests, manager, documents, closing, openings>>

Remove(k) ==
    /\ Release(k)
    /\ order' = Without(order, k)
    /\ state' = [state EXCEPT ![k] = "none"]

Discard(k) ==
    /\ state[k] # "none"
    /\ Remove(k)
    /\ UNCHANGED <<opening, record, requests, settling, openings>>

Applies(s) ==
    /\ state[s.key] # "none"
    /\ record[s.key] = s.record
    /\ s.kind = "sleep" => state[s.key] = "open" /\ opening[s.key] = s.opening

Settled(s) ==
    /\ settling' = settling \ {s}
    /\ IF ~Applies(s)
       THEN UNCHANGED <<order, state, manager, documents, closing>>
       ELSE IF s.kind = "close"
       THEN Remove(s.key)
       ELSE /\ Release(s.key)
            /\ state' = [state EXCEPT ![s.key] = "sleeping"]
            /\ UNCHANGED order
    /\ UNCHANGED <<opening, record, requests, openings>>

NotSettled(s) ==
    /\ settling' = settling \ {s}
    /\ UNCHANGED <<order, state, opening, record, requests, manager, documents, closing, openings>>

Fail(r) ==
    IF Current(r) \/ (~FailureNamesOpening /\ state[r.key] # "none")
    THEN state' = [state EXCEPT ![r.key] = "failed"]
    ELSE UNCHANGED state

FetchEnds(r) ==
    /\ r.stage = "fetching"
    /\ \/ /\ requests' = (requests \ {r}) \cup {[r EXCEPT !.stage = "fetched"]}
          /\ UNCHANGED state
       \/ /\ requests' = requests \ {r}
          /\ Fail(r)
    /\ UNCHANGED <<order, opening, record, settling, manager, documents, closing, openings>>

Materialize(r) ==
    /\ r.stage = "fetched"
    /\ IF Current(r)
       THEN /\ WaitsForClose => documents[r.key] = "none"
            /\ requests' = (requests \ {r}) \cup {[r EXCEPT !.stage = "opening"]}
            /\ state' = [state EXCEPT ![r.key] = "open"]
            /\ manager' = Placed(r.key)
            /\ documents' = [documents EXCEPT ![r.key] = "loading"]
       ELSE /\ requests' = requests \ {r}
            /\ UNCHANGED <<state, manager, documents>>
    /\ UNCHANGED <<order, opening, record, settling, closing, openings>>

EngineEnds(r) ==
    /\ r.stage = "opening"
    /\ requests' = requests \ {r}
    /\ \/ /\ documents' = [documents EXCEPT ![r.key] = IF @ = "none" THEN @ ELSE "loaded"]
          /\ UNCHANGED <<state, manager, closing>>
       \/ /\ Fail(r)
          /\ IF closing[r.key]
             THEN /\ manager' = Without(manager, r.key)
                  /\ documents' = [documents EXCEPT ![r.key] = "none"]
                  /\ closing' = [closing EXCEPT ![r.key] = FALSE]
             ELSE /\ documents' = [documents EXCEPT ![r.key] = IF @ = "none" THEN @ ELSE "error"]
                  /\ UNCHANGED <<manager, closing>>
    /\ UNCHANGED <<order, opening, record, settling, openings>>

EngineCloses(k) ==
    /\ closing[k]
    /\ documents[k] = "loaded"
    /\ closing' = [closing EXCEPT ![k] = FALSE]
    /\ manager' = Without(manager, k)
    /\ documents' = [documents EXCEPT ![k] = "none"]
    /\ UNCHANGED <<order, state, opening, record, requests, settling, openings>>

RendererMoves(k) ==
    /\ k \in Elements(manager)
    /\ \E i \in DOMAIN manager :
        /\ manager' = Insert(Without(manager, k), i, k)
        /\ manager' # manager
    /\ order' = Follow(manager')
    /\ UNCHANGED <<state, opening, record, requests, settling, documents, closing, openings>>

Interchangeable == Permutations(Keys)

Next ==
    \/ \E k \in Keys :
        \/ Ask(k)
        \/ Wake(k)
        \/ Reload(k)
        \/ Settle(k)
        \/ Discard(k)
        \/ EngineCloses(k)
        \/ RendererMoves(k)
    \/ \E s \in settling : Settled(s) \/ NotSettled(s)
    \/ \E r \in requests : FetchEnds(r) \/ Materialize(r) \/ EngineEnds(r)

RequestOf(k, n, stage) == [key |-> k, opening |-> n, stage |-> stage]

Fairness ==
    \A k \in Keys :
        /\ WF_vars(EngineCloses(k))
        /\ \A n \in 1..MaxOpenings :
            /\ WF_vars(RequestOf(k, n, "fetching") \in requests /\ FetchEnds(RequestOf(k, n, "fetching")))
            /\ WF_vars(RequestOf(k, n, "fetched") \in requests /\ Materialize(RequestOf(k, n, "fetched")))
            /\ WF_vars(RequestOf(k, n, "opening") \in requests /\ EngineEnds(RequestOf(k, n, "opening")))

Spec == Init /\ [][Next]_vars /\ Fairness

OneRecordEach ==
    /\ \A i, j \in DOMAIN order : i # j => order[i] # order[j]
    /\ Elements(order) = {k \in Keys : state[k] # "none"}

OpenHasDocument ==
    \A k \in Keys : state[k] = "open" => documents[k] \in {"loading", "loaded"} /\ ~closing[k]

DocumentHasRecord ==
    \A k \in Keys :
        documents[k] # "none" => closing[k] \/ state[k] \in {"open", "failed"}

OneDocumentEach ==
    /\ \A i, j \in DOMAIN manager : i # j => manager[i] # manager[j]
    /\ Elements(manager) = {k \in Keys : documents[k] # "none"}

ManagerAgrees ==
    SelectSeq(manager, LAMBDA k : k \in Open) = SelectSeq(order, LAMBDA k : k \in Open)

StaleRequestChangesNoTab ==
    [][\A r \in requests \ requests' :
        ~Current(r) => UNCHANGED <<order, state>>]_vars

StaleSettleChangesNoTab ==
    [][\A s \in settling \ settling' :
        ~Applies(s) => UNCHANGED <<order, state>>]_vars

ClosedStaysClosed ==
    [][\A k \in Keys :
        state[k] = "none" /\ state'[k] # "none" => opening'[k] = openings']_vars

PlacesStay ==
    [][\/ \E k \in Keys : RendererMoves(k)
       \/ \A i, j \in DOMAIN order :
            i < j /\ {order[i], order[j]} \subseteq Elements(order')
                => Position(order', order[i]) < Position(order', order[j])]_vars

EveryOpeningEnds ==
    \A k \in Keys : state[k] = "loading" ~> state[k] # "loading"

=============================================================================
