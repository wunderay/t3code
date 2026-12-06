import Std

set_option warningAsError true

/- Check with Lean 4.19.0: lean apps/server/proofs/UsageLimitAccountSwitch.lean

Models the reset predicates in ProjectionStore.getLimitRecoveryCandidates and
UsageLimitRecoveryWorker.limitSwitchCommand. Times are normalized milliseconds.
`canSwitch` groups the other projection, preference, and thread guards. The
ranked list is the output of balanceAccount's eligibility filters and sort,
with the failed account excluded. The retry model takes dispatch outcomes as input.
-/
namespace UsageLimitAccountSwitch

def projected (reset : Option Int) (completed now : Int) : Prop :=
  match reset with
  | none => True
  | some time => completed < time ∧ now < time

def workerAllows (reset : Option Int) (now : Int) : Prop :=
  match reset with
  | none => True
  | some time => now < time

instance (reset : Option Int) (completed now : Int) : Decidable (projected reset completed now) :=
  match reset with
  | none => isTrue trivial
  | some time => inferInstanceAs (Decidable (completed < time ∧ now < time))

instance (reset : Option Int) (now : Int) : Decidable (workerAllows reset now) :=
  match reset with
  | none => isTrue trivial
  | some time => inferInstanceAs (Decidable (now < time))

def switchTarget {Account : Type} (canSwitch : Prop) [Decidable canSwitch]
    (reset : Option Int) (completed now : Int) (ranked : List Account) : Option Account :=
  if canSwitch ∧ projected reset completed now ∧ workerAllows reset now
  then ranked.head?
  else none

theorem projected_implies_workerAllows {reset : Option Int} {completed now : Int}
    (admitted : projected reset completed now) : workerAllows reset now := by
  cases reset with
  | none => trivial
  | some _ => exact admitted.2

theorem selects_best_with_or_without_reset {Account : Type} {canSwitch : Prop}
    [Decidable canSwitch] (allowed : canSwitch) {reset : Option Int} {completed now : Int}
    (admitted : projected reset completed now) (best : Account) (others : List Account) :
    switchTarget canSwitch reset completed now (best :: others) = some best := by
  simp [switchTarget, allowed, admitted, projected_implies_workerAllows admitted]

theorem old_untimed_failure_selects_best {Account : Type} {canSwitch : Prop}
    [Decidable canSwitch] (allowed : canSwitch) (completed now : Int)
    (best : Account) (others : List Account) :
    switchTarget canSwitch none completed now (best :: others) = some best :=
  selects_best_with_or_without_reset (reset := none) allowed trivial best others

theorem known_reset_at_or_before_now_does_not_switch {Account : Type} (canSwitch : Prop)
    [Decidable canSwitch] {completed now reset : Int} (elapsed : reset ≤ now)
    (ranked : List Account) :
    switchTarget canSwitch (some reset) completed now ranked = none := by
  simp [switchTarget, projected, workerAllows, Int.not_lt.mpr elapsed]

-- Each window is classified by applicability and whether it reports remaining quota.
def clearsUndatedLimit (failedAt checkedAt : Int) (available : Bool)
    (windows : List (Bool × Bool)) : Bool :=
  available && decide (failedAt < checkedAt) && windows.any (fun window => window.1 && window.2)

theorem clearsUndatedLimit_iff (failedAt checkedAt : Int) (available : Bool)
    (windows : List (Bool × Bool)) :
    clearsUndatedLimit failedAt checkedAt available windows = true ↔
      available = true ∧ failedAt < checkedAt ∧ (true, true) ∈ windows := by
  have headroom : windows.any (fun window => window.1 && window.2) = true ↔
      (true, true) ∈ windows := by
    rw [List.any_eq_true]
    constructor
    · rintro ⟨⟨applicable, remaining⟩, member, accepted⟩
      cases applicable <;> cases remaining <;> simp_all
    · intro member
      exact ⟨(true, true), member, rfl⟩
  simp [clearsUndatedLimit, headroom, and_assoc]

inductive DispatchResult where
  | accepted
  | previouslyRejected
  | retryableFailure

def nextAttempt {Account : Type} (result : DispatchResult) (target : Option Account) :
    Option Account :=
  match result with
  | .retryableFailure => target
  | .accepted | .previouslyRejected => none

theorem finite_retryable_failures_keep_the_target {Account : Type} (target : Account)
    (failures : Nat) :
    (List.replicate failures DispatchResult.retryableFailure).foldl
      (fun pending result => nextAttempt result pending) (some target) = some target := by
  induction failures with
  | zero => rfl
  | succ failures previous =>
    simpa [List.replicate_succ, nextAttempt] using previous

end UsageLimitAccountSwitch
