package events

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestPostgresStoreConsolidatesInvocation(t *testing.T) {
	dsn := os.Getenv("AGENTMESH_TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("AGENTMESH_TEST_POSTGRES_DSN is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store, err := NewPostgresStore(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	invocationID := "test-invocation-consolidation"
	for _, eventType := range []string{TypeInvokeStarted, TypeInvokeCompleted} {
		data := map[string]any{
			"invocation_id": invocationID, "caller_id": "planner-1", "callee_id": "writer-1",
			"capability": "write-questions", "method": "message/send", "payload_bytes": int64(99),
		}
		if eventType == TypeInvokeCompleted {
			data["duration_ms"] = int64(12)
			data["ok"] = true
		}
		if _, err := store.Save(ctx, Normalize(eventType, data)); err != nil {
			t.Fatal(err)
		}
	}
	invocations, err := store.ListInvocations(ctx, InvocationListOptions{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	for _, invocation := range invocations {
		if invocation.InvocationID == invocationID {
			if invocation.Status != "ok" || invocation.LatencyMs == nil || *invocation.LatencyMs != 12 || invocation.CompletedAt == nil {
				t.Fatalf("unexpected invocation: %+v", invocation)
			}
			return
		}
	}
	t.Fatalf("invocation %q not found", invocationID)
}
