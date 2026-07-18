package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/neontvn/agent-mesh/internal/events"
)

type testStore struct {
	invocations []events.Invocation
}

func (s *testStore) Save(context.Context, events.Event) (events.Event, error) {
	return events.Event{}, nil
}

func (s *testStore) ListRecent(context.Context, events.ListOptions) ([]events.Event, error) {
	return nil, nil
}

func (s *testStore) ListInvocations(context.Context, events.InvocationListOptions) ([]events.Invocation, error) {
	return s.invocations, nil
}

func (s *testStore) Close() {}

func TestInvocationsAPI(t *testing.T) {
	store := &testStore{invocations: []events.Invocation{{
		InvocationID: "inv-1",
		StartedAt:    time.Now().UTC(),
		Caller:       "planner-1",
		Callee:       "writer-1",
		Capability:   "write-questions",
		Status:       "pending",
	}}}
	server := NewServer(NewEventBus(), store)
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/invocations?limit=20", nil)

	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	var response struct {
		Invocations []events.Invocation `json:"invocations"`
	}
	if err := json.NewDecoder(recorder.Body).Decode(&response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(response.Invocations) != 1 || response.Invocations[0].InvocationID != "inv-1" {
		t.Fatalf("response = %+v, want inv-1", response)
	}
}
