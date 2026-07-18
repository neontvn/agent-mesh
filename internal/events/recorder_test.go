package events

import (
	"context"
	"testing"
)

type fakeStore struct{ events []Event }

func (f *fakeStore) Save(_ context.Context, event Event) (Event, error) {
	event.ID = int64(len(f.events) + 1)
	f.events = append(f.events, event)
	return event, nil
}
func (f *fakeStore) ListRecent(context.Context, ListOptions) ([]Event, error) { return f.events, nil }
func (f *fakeStore) ListInvocations(context.Context, InvocationListOptions) ([]Invocation, error) {
	return nil, nil
}
func (f *fakeStore) Close() {}

type fakePublisher struct{ events []Event }

func (f *fakePublisher) PublishEvent(event Event) { f.events = append(f.events, event) }

func TestRecorderSavesBeforePublishing(t *testing.T) {
	store, publisher := &fakeStore{}, &fakePublisher{}
	event, err := NewRecorder(store, publisher).Record(context.Background(), TypeInvokeStarted, map[string]any{"caller_id": "demo", "callee_id": "planner-1"})
	if err != nil || event.ID != 1 || len(store.events) != 1 || len(publisher.events) != 1 {
		t.Fatalf("event=%+v err=%v stored=%d published=%d", event, err, len(store.events), len(publisher.events))
	}
}

func TestRecorderSkipsHeartbeats(t *testing.T) {
	store, publisher := &fakeStore{}, &fakePublisher{}
	if _, err := NewRecorder(store, publisher).Record(context.Background(), TypeAgentHeartbeat, map[string]any{"agent_id": "writer-1"}); err != nil {
		t.Fatal(err)
	}
	if len(store.events) != 0 || len(publisher.events) != 0 {
		t.Fatalf("stored=%d published=%d", len(store.events), len(publisher.events))
	}
}
