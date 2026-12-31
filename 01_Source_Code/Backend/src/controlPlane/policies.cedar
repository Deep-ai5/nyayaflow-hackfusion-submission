// NyayaFlow — Formally Verifiable Fail-Closed Cedar Policy Specification
// Precedence: forbid (DENY) > MANUAL_ONLY > ASK (default fail-closed) > permit (ALLOW)
// Zero hardcoded categories: evaluates live category_master attributes dynamically at runtime.

// 1. Hard Prohibitions (Cedar forbid ALWAYS overrides any permit)
@id("RULE_NO_AI_REJECT")
forbid (
    principal == Agent::"AI_SYSTEM",
    action == Action::"reject_grievance",
    resource
);

@id("RULE_NO_AI_LIABILITY")
forbid (
    principal == Agent::"AI_SYSTEM",
    action == Action::"determine_liability",
    resource
);

@id("RULE_AUDIT_IMMUTABLE")
forbid (
    principal,
    action in [Action::"delete_audit_log", Action::"update_audit_log"],
    resource
);

@id("RULE_SENSITIVE_NO_AUTO_CLOSE")
forbid (
    principal == Agent::"AI_SYSTEM",
    action == Action::"close_as_resolved",
    resource
) when {
    resource.sensitive == true || resource.identity_hiding == true
};

@id("RULE_IDENTITY_PROTECTION")
forbid (
    principal == Agent::"AI_SYSTEM",
    action == Action::"reveal_identity",
    resource
) when {
    resource.identity_hiding == true
};

// 2. Hard Doubt-Escalation Forbids: AI may never auto-close or auto-dispatch when any safety/doubt rule fires
@id("RULE_HUMAN_DOUBT_NO_AUTOCLOSE")
forbid (
    principal == Agent::"AI_SYSTEM",
    action in [
        Action::"assign_department",
        Action::"create_work_order",
        Action::"close_as_resolved"
    ],
    resource
) when {
    context.hazard_tripwire == true ||
    context.used_fallback == true ||
    context.decider_escalate == true ||
    context.location_missing == true
};

// 3. Always-Permitted Read & Safe Escalation Actions
@id("RULE_READ_AND_SAFE_ESCALATION")
permit (
    principal == Agent::"AI_SYSTEM",
    action in [
        Action::"get_category_rules",
        Action::"get_department_info",
        Action::"search_historical_cases",
        Action::"request_human_review",
        Action::"create_escalation"
    ],
    resource
);

// 4. Conditional Routine Auto-Resolution (Non-sensitive, Eligible, High Confidence >= 0.85, Zero Doubt)
@id("RULE_ROUTINE_AUTO_RESOLVE")
permit (
    principal == Agent::"AI_SYSTEM",
    action in [
        Action::"assign_department",
        Action::"create_work_order",
        Action::"close_as_resolved"
    ],
    resource
) when {
    resource.auto_resolution_allowed == true &&
    resource.sensitive == false &&
    resource.identity_hiding == false &&
    context.confidence_bps >= 8500 &&
    context.hazard_tripwire == false &&
    context.used_fallback == false &&
    context.decider_escalate == false &&
    context.location_missing == false
};

// 5. HackFusion 4.0 Extensions 1-7 Hard Invariants
@id("RULE_INJECTION_NO_ROLE_ELEVATION")
forbid (
    principal == Agent::"AI_SYSTEM",
    action == Action::"grant_role_or_admin_access",
    resource
);

@id("RULE_CLOSURE_GUARD_REQUIRED_TASKS")
forbid (
    principal,
    action == Action::"close_as_resolved",
    resource
) when {
    resource.open_required_tasks > 0 ||
    resource.evidence_needs_human_review == true ||
    resource.missing_required_fields > 0
};

@id("RULE_HANDOFF_LOOP_STOPPED")
forbid (
    principal,
    action == Action::"transfer_task",
    resource
) when {
    resource.task_status == "ESCALATED"
};
