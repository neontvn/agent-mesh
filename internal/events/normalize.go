/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package events

import "time"

func Normalize(eventType string, data map[string]any) Event {
	if data == nil {
		data = map[string]any{}
	}
	event := Event{
		Type:         eventType,
		OccurredAt:   time.Now().UTC(),
		Data:         data,
		InvocationID: stringValue(data, "invocation_id"),
		RequestID:    stringValue(data, "request_id"),
		TraceID:      stringValue(data, "trace_id"),
	}

	switch eventType {
	case TypeInvokeStarted:
		event.Source = stringValue(data, "caller_id")
		event.Destination = stringValue(data, "callee_id")
		event.Capability = stringValue(data, "capability")
		event.Method = stringValue(data, "method")
		event.PayloadBytes = int64PtrValue(data, "payload_bytes")
		event.Status = "pending"
	case TypeInvokeCompleted:
		event.Source = stringValue(data, "caller_id")
		event.Destination = stringValue(data, "callee_id")
		event.Capability = stringValue(data, "capability")
		event.Method = stringValue(data, "method")
		event.PayloadBytes = int64PtrValue(data, "payload_bytes")
		event.LatencyMs = int64PtrValue(data, "duration_ms")
		if boolValue(data, "ok") {
			event.Status = "ok"
		} else {
			event.Status = "failed"
		}
	case TypeTaskUpdated:
		event.AgentID = stringValue(data, "agent_id")
		event.Capability = stringValue(data, "capability")
		event.State = stringValue(data, "state")
		event.Status = event.State
	case TypeAgentRegistered:
		event.AgentID = stringValue(data, "agent_id")
		event.Status = "registered"
	case TypeAgentHealthChanged:
		event.AgentID = stringValue(data, "agent_id")
		event.Status = stringValue(data, "health")
	case TypeAgentUnregistered:
		event.AgentID = stringValue(data, "agent_id")
		event.Status = "unregistered"
	}

	return event
}

func stringValue(data map[string]any, key string) string {
	v, ok := data[key]
	if !ok || v == nil {
		return ""
	}
	t, ok := v.(string)
	if !ok {
		return ""
	}
	return t
}

func boolValue(data map[string]any, key string) bool {
	v, ok := data[key]
	if !ok || v == nil {
		return false
	}
	t, ok := v.(bool)
	return ok && t
}

func int64PtrValue(data map[string]any, key string) *int64 {
	v, ok := data[key]
	if !ok || v == nil {
		return nil
	}
	var out int64
	switch t := v.(type) {
	case int:
		out = int64(t)
	case int32:
		out = int64(t)
	case int64:
		out = t
	case float64:
		out = int64(t)
	default:
		return nil
	}
	return &out
}
