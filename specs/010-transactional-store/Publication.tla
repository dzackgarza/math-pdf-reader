---- MODULE Publication ----
EXTENDS Naturals

CONSTANTS Operations, MaxCrashes

VARIABLES pdf, staged, folder, markdown, folderBackup, markdownBackup,
          trash, record, extraction, row, step, crashes

vars == <<pdf, staged, folder, markdown, folderBackup, markdownBackup,
          trash, record, extraction, row, step, crashes>>
artifacts == <<folder, markdown, folderBackup, markdownBackup, extraction>>
paper == <<pdf, staged, record>>

NoRow == [kind |-> "none", state |-> "none"]
Prepared(kind) == [kind |-> kind, state |-> "prepared"]
Committed(kind) == [kind |-> kind, state |-> "committed"]

Init ==
    /\ pdf = "old" /\ staged = "none" /\ record = "old"
    /\ folder = "old" /\ markdown = "old" /\ extraction = "old"
    /\ folderBackup = "none" /\ markdownBackup = "none"
    /\ trash = {}
    /\ row = NoRow
    /\ step = "idle"
    /\ crashes = 0

Begin(kind) ==
    /\ step = "idle" /\ row = NoRow
    /\ kind \in Operations
    /\ pdf = "old"
    /\ kind = "extraction" => extraction = "old"
    /\ row' = Prepared(kind)
    /\ step' = kind
    /\ UNCHANGED <<paper, artifacts, trash, crashes>>

TrashPaper ==
    /\ step = "removal" /\ pdf /= "none"
    /\ pdf' = "none"
    /\ trash' = trash \cup {<<"pdf", pdf>>, <<"folder", folder>>, <<"markdown", markdown>>}
    /\ folder' = "none" /\ markdown' = "none"
    /\ UNCHANGED <<staged, record, folderBackup, markdownBackup, extraction, row, step, crashes>>

RecordRemoval ==
    /\ step = "removal" /\ pdf = "none"
    /\ record' = "removed" /\ extraction' = "none"
    /\ row' = NoRow /\ step' = "idle"
    /\ UNCHANGED <<pdf, staged, folder, markdown, folderBackup, markdownBackup, trash, crashes>>

StageReplacement ==
    /\ step = "replacement" /\ staged = "none" /\ row.state = "prepared"
    /\ staged' = "new"
    /\ UNCHANGED <<pdf, record, artifacts, trash, row, step, crashes>>

ExchangePaper ==
    /\ step = "replacement" /\ staged = "new"
    /\ pdf' = "new" /\ staged' = pdf
    /\ UNCHANGED <<record, artifacts, trash, row, step, crashes>>

RecordReplacement ==
    /\ step = "replacement" /\ staged = "old" /\ row.state = "prepared"
    /\ record' = "new" /\ row' = Committed("replacement")
    /\ UNCHANGED <<pdf, staged, artifacts, trash, step, crashes>>

RefuseReplacement ==
    /\ step = "replacement" /\ staged = "old" /\ row.state = "prepared"
    /\ pdf' = "old" /\ staged' = "new" /\ step' = "recover"
    /\ UNCHANGED <<record, artifacts, trash, row, crashes>>

TrashReplaced ==
    /\ step = "replacement" /\ row.state = "committed" /\ staged = "old"
    /\ trash' = trash \cup {<<"pdf", staged>>} /\ staged' = "none"
    /\ UNCHANGED <<pdf, record, artifacts, row, step, crashes>>

ExchangeFolder ==
    /\ step = "extraction" /\ row.state = "prepared" /\ folder = "old"
    /\ folder' = "new" /\ folderBackup' = "old"
    /\ UNCHANGED <<paper, markdown, markdownBackup, extraction, trash, row, step, crashes>>

ExchangeMarkdown ==
    /\ step = "extraction" /\ row.state = "prepared" /\ folder = "new" /\ markdown = "old"
    /\ markdown' = "new" /\ markdownBackup' = "old"
    /\ UNCHANGED <<paper, folder, folderBackup, extraction, trash, row, step, crashes>>

RecordExtraction ==
    /\ step = "extraction" /\ row.state = "prepared" /\ markdown = "new"
    /\ extraction' = "new" /\ row' = Committed("extraction")
    /\ UNCHANGED <<paper, folder, markdown, folderBackup, markdownBackup, trash, step, crashes>>

TrashExtracted ==
    /\ step = "extraction" /\ row.state = "committed" /\ folderBackup = "old"
    /\ trash' = trash \cup {<<"folder", folderBackup>>, <<"markdown", markdownBackup>>}
    /\ folderBackup' = "none" /\ markdownBackup' = "none"
    /\ UNCHANGED <<paper, folder, markdown, extraction, row, step, crashes>>

DropRow ==
    /\ step \in {"replacement", "extraction"} /\ row.state = "committed"
    /\ staged = "none" /\ folderBackup = "none" /\ markdownBackup = "none"
    /\ row' = NoRow /\ step' = "idle"
    /\ UNCHANGED <<paper, artifacts, trash, crashes>>

Crash ==
    /\ step /= "down" /\ crashes < MaxCrashes
    /\ step' = "down" /\ crashes' = crashes + 1
    /\ UNCHANGED <<paper, artifacts, trash, row>>

Restart ==
    /\ step = "down" /\ step' = "recover"
    /\ UNCHANGED <<paper, artifacts, trash, row, crashes>>

Resume ==
    /\ step = "recover"
    /\ \/ row = NoRow /\ step' = "idle"
       \/ row.kind = "removal" /\ pdf = "none" /\ step' = "removal"
       \/ row.kind = "replacement" /\ (staged = "old" \/ row.state = "committed")
          /\ step' = "replacement"
       \/ row.kind = "extraction" /\ row.state = "committed" /\ step' = "extraction"
    /\ UNCHANGED <<paper, artifacts, trash, row, crashes>>

AbandonRemoval ==
    /\ step = "recover" /\ row.kind = "removal" /\ pdf /= "none"
    /\ row' = NoRow /\ step' = "idle"
    /\ UNCHANGED <<paper, artifacts, trash, crashes>>

AbandonReplacement ==
    /\ step = "recover" /\ row = Prepared("replacement") /\ staged /= "old"
    /\ staged' = "none"
    /\ row' = NoRow /\ step' = "idle"
    /\ UNCHANGED <<pdf, record, artifacts, trash, crashes>>

RevertMarkdown ==
    /\ step = "recover" /\ row = Prepared("extraction") /\ markdownBackup = "old"
    /\ markdown' = markdownBackup /\ markdownBackup' = "none"
    /\ UNCHANGED <<paper, folder, folderBackup, extraction, trash, row, step, crashes>>

RevertFolder ==
    /\ step = "recover" /\ row = Prepared("extraction")
    /\ markdownBackup = "none" /\ folderBackup = "old"
    /\ folder' = folderBackup /\ folderBackup' = "none"
    /\ UNCHANGED <<paper, markdown, markdownBackup, extraction, trash, row, step, crashes>>

AbandonExtraction ==
    /\ step = "recover" /\ row = Prepared("extraction")
    /\ markdownBackup = "none" /\ folderBackup = "none"
    /\ row' = NoRow /\ step' = "idle"
    /\ UNCHANGED <<paper, artifacts, trash, crashes>>

Advance ==
    \/ TrashPaper \/ RecordRemoval
    \/ StageReplacement \/ ExchangePaper \/ RecordReplacement \/ RefuseReplacement
    \/ TrashReplaced
    \/ ExchangeFolder \/ ExchangeMarkdown \/ RecordExtraction \/ TrashExtracted
    \/ DropRow \/ Restart \/ Resume
    \/ AbandonRemoval \/ AbandonReplacement
    \/ RevertMarkdown \/ RevertFolder \/ AbandonExtraction

Next == Advance \/ Crash \/ \E kind \in Operations : Begin(kind)

Spec == Init /\ [][Next]_vars /\ WF_vars(Advance)

RecordsMatchFiles ==
    row = NoRow =>
        /\ (record = "removed") = (pdf = "none")
        /\ pdf /= "none" => record = pdf
        /\ folder = markdown
        /\ pdf /= "none" => extraction = folder
        /\ staged = "none" /\ folderBackup = "none" /\ markdownBackup = "none"

OldBytesKept ==
    /\ "old" \in {pdf, staged} \/ <<"pdf", "old">> \in trash
    /\ "old" \in {folder, folderBackup} \/ <<"folder", "old">> \in trash
    /\ "old" \in {markdown, markdownBackup} \/ <<"markdown", "old">> \in trash

RemovalNeverPrecedesTrash == record = "removed" => pdf = "none"

EachOperationEnds == (row /= NoRow) ~> (row = NoRow)
====
