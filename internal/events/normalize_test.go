package events

import "testing"

func TestNormalizeInvokeCompleted(t *testing.T) {
	event := Normalize(TypeInvokeCompleted, map[string]any{
		"invocation_id": "inv-123",
		"caller_id":     "planner-1",
		"callee_id":     "writer-1",
		"capability":    "write-questions",
		"duration_ms":   int64(42),
		"ok":            true,
		"method":        "message/send",
		"payload_bytes": int64(512),
	})
	if event.Source != "planner-1" || event.Destination != "writer-1" || event.InvocationID != "inv-123" {
		t.Fatalf("unexpected event: %+v", event)
	}
	if event.Status != "ok" || event.LatencyMs == nil || *event.LatencyMs != 42 {
		t.Fatalf("unexpected completed event: %+v", event)
	}
}

func TestNormalizeTaskUpdated(t *testing.T) {
	event := Normalize(TypeTaskUpdated, map[string]any{"agent_id": "writer-1", "capability": "write-questions", "state": "working"})
	if event.AgentID != "writer-1" || event.Status != "working" || event.State != "working" {
		t.Fatalf("unexpected task event: %+v", event)
	}
}

func TestNormalizeAgentRegistered(t *testing.T) {
	event := Normalize(TypeAgentRegistered, map[string]any{"agent_id": "critic-1", "capabilities": []string{"critique"}})
	if event.AgentID != "critic-1" || event.Status != "registered" {
		t.Fatalf("unexpected registration event: %+v", event)
	}
}
