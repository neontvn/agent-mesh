/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package web

import (
	"sync"

	"github.com/neontvn/agent-mesh/internal/events"
)

type EventType = string

const (
	EventAgentRegistered    EventType = events.TypeAgentRegistered
	EventAgentUnregistered  EventType = events.TypeAgentUnregistered
	EventAgentHeartbeat     EventType = events.TypeAgentHeartbeat
	EventAgentHealthChanged EventType = events.TypeAgentHealthChanged
	EventInvokeStarted      EventType = events.TypeInvokeStarted
	EventInvokeCompleted    EventType = events.TypeInvokeCompleted
	EventTaskUpdated        EventType = events.TypeTaskUpdated
)

type EventBus struct {
	mu          sync.RWMutex
	subscribers map[chan events.Event]struct{}
}

func NewEventBus() *EventBus {
	return &EventBus{subscribers: map[chan events.Event]struct{}{}}
}

func (b *EventBus) Subscribe() chan events.Event {
	b.mu.Lock()
	defer b.mu.Unlock()
	ch := make(chan events.Event, 64)
	b.subscribers[ch] = struct{}{}
	return ch
}

func (b *EventBus) Unsubscribe(ch chan events.Event) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, ok := b.subscribers[ch]; !ok {
		return
	}
	delete(b.subscribers, ch)
	close(ch)
}

func (b *EventBus) Publish(t EventType, data map[string]any) {
	b.PublishEvent(events.Normalize(t, data))
}

func (b *EventBus) PublishEvent(event events.Event) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	for ch := range b.subscribers {
		select {
		case ch <- event:
		default:
		}
	}
}
