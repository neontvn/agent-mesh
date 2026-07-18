/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package server

import (
	"context"
	"sync"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	agentmeshv1 "github.com/neontvn/agent-mesh/api/v1"
	"github.com/neontvn/agent-mesh/internal/events"
	"github.com/neontvn/agent-mesh/internal/web"
	pb "github.com/neontvn/agent-mesh/proto/agentmesh/v1"
)

type ControlPlaneServer struct {
	pb.UnimplementedControlPlaneServer
	K8sClient  client.Client
	Namespace  string
	Bus        *web.EventBus
	Recorder   *events.Recorder
	rrMu       sync.Mutex
	rrCounters map[string]int
}

func (s *ControlPlaneServer) Register(ctx context.Context, req *pb.RegisterRequest) (*pb.RegisterResponse, error) {
	agent := &agentmeshv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: req.AgentId, Namespace: s.Namespace},
		Spec: agentmeshv1.AgentSpec{
			Capabilities: req.Capabilities,
			Endpoint:     req.Endpoint,
			Metadata:     req.Metadata,
			AgentCard:    req.AgentCard,
		},
	}
	err := s.K8sClient.Create(ctx, agent)
	if apierrors.IsAlreadyExists(err) {
		var existing agentmeshv1.Agent
		if getErr := s.K8sClient.Get(ctx, client.ObjectKey{Namespace: s.Namespace, Name: req.AgentId}, &existing); getErr != nil {
			return nil, getErr
		}
		existing.Spec = agent.Spec
		if updateErr := s.K8sClient.Update(ctx, &existing); updateErr != nil {
			return nil, updateErr
		}
	} else if err != nil {
		return nil, err
	}

	data := map[string]any{"agent_id": req.AgentId, "capabilities": req.Capabilities, "endpoint": req.Endpoint}
	if s.Recorder != nil {
		if _, err := s.Recorder.Record(ctx, events.TypeAgentRegistered, data); err != nil {
			return nil, err
		}
	} else if s.Bus != nil {
		s.Bus.Publish(web.EventAgentRegistered, data)
	}
	return &pb.RegisterResponse{LeaseId: req.AgentId, LeaseTtlSeconds: 30}, nil
}

func (s *ControlPlaneServer) Heartbeat(ctx context.Context, req *pb.HeartbeatRequest) (*pb.HeartbeatResponse, error) {
	var agent agentmeshv1.Agent
	if err := s.K8sClient.Get(ctx, client.ObjectKey{Namespace: s.Namespace, Name: req.AgentId}, &agent); err != nil {
		return nil, err
	}
	now := metav1.Now()
	agent.Status.LastHeartbeat = &now
	agent.Status.Health = healthStateToString(req.Health)
	if err := s.K8sClient.Status().Update(ctx, &agent); err != nil {
		return nil, err
	}
	if s.Bus != nil {
		s.Bus.Publish(web.EventAgentHeartbeat, map[string]any{
			"agent_id": req.AgentId, "health": agent.Status.Health,
			"capabilities": agent.Spec.Capabilities, "endpoint": agent.Spec.Endpoint,
		})
	}
	return &pb.HeartbeatResponse{LeaseTtlSeconds: 30}, nil
}

func healthStateToString(h pb.HealthState) string {
	switch h {
	case pb.HealthState_HEALTH_STATE_HEALTHY:
		return "healthy"
	case pb.HealthState_HEALTH_STATE_DEGRADED:
		return "degraded"
	case pb.HealthState_HEALTH_STATE_UNHEALTHY:
		return "unhealthy"
	default:
		return ""
	}
}

func (s *ControlPlaneServer) Discover(ctx context.Context, req *pb.DiscoverRequest) (*pb.DiscoverResponse, error) {
	var list agentmeshv1.AgentList
	if err := s.K8sClient.List(ctx, &list, client.InNamespace(s.Namespace)); err != nil {
		return nil, err
	}
	var matches []*pb.AgentInfo
	for i := range list.Items {
		agent := &list.Items[i]
		if hasCapability(agent.Spec.Capabilities, req.Capability) && agent.Status.Health != "unhealthy" {
			matches = append(matches, agentToInfo(agent))
		}
	}
	return &pb.DiscoverResponse{Agents: matches}, nil
}

func (s *ControlPlaneServer) SelectTarget(ctx context.Context, req *pb.SelectTargetRequest) (*pb.SelectTargetResponse, error) {
	discovered, err := s.Discover(ctx, &pb.DiscoverRequest{Capability: req.Capability})
	if err != nil {
		return nil, err
	}
	if len(discovered.Agents) == 0 {
		return nil, status.Errorf(codes.NotFound, "no healthy agents for capability %q", req.Capability)
	}
	s.rrMu.Lock()
	if s.rrCounters == nil {
		s.rrCounters = map[string]int{}
	}
	index := s.rrCounters[req.Capability] % len(discovered.Agents)
	s.rrCounters[req.Capability]++
	s.rrMu.Unlock()
	return &pb.SelectTargetResponse{Agent: discovered.Agents[index]}, nil
}

func hasCapability(capabilities []string, wanted string) bool {
	for _, capability := range capabilities {
		if capability == wanted {
			return true
		}
	}
	return false
}

func agentToInfo(agent *agentmeshv1.Agent) *pb.AgentInfo {
	return &pb.AgentInfo{
		AgentId: agent.Name, Capabilities: agent.Spec.Capabilities, Endpoint: agent.Spec.Endpoint,
		Metadata: agent.Spec.Metadata, AgentCard: agent.Spec.AgentCard,
	}
}

func (s *ControlPlaneServer) ReportInvoke(ctx context.Context, req *pb.ReportInvokeRequest) (*pb.ReportInvokeResponse, error) {
	data := map[string]any{
		"invocation_id": req.InvocationId,
		"caller_id":     req.CallerId,
		"callee_id":     req.CalleeId,
		"capability":    req.Capability,
		"duration_ms":   req.DurationMs,
		"ok":            req.Ok,
		"method":        req.Method,
		"payload_bytes": req.PayloadBytes,
	}
	eventType := events.TypeInvokeCompleted
	if req.Phase == "started" {
		eventType = events.TypeInvokeStarted
	}
	if s.Recorder != nil {
		if _, err := s.Recorder.Record(ctx, eventType, data); err != nil {
			return nil, err
		}
	} else if s.Bus != nil {
		s.Bus.Publish(eventType, data)
	}
	return &pb.ReportInvokeResponse{}, nil
}

func (s *ControlPlaneServer) ReportTaskEvent(ctx context.Context, req *pb.ReportTaskEventRequest) (*pb.ReportTaskEventResponse, error) {
	data := map[string]any{
		"agent_id": req.AgentId, "task_id": req.TaskId, "context_id": req.ContextId,
		"capability": req.Capability, "state": req.State,
	}
	if s.Recorder != nil {
		if _, err := s.Recorder.Record(ctx, events.TypeTaskUpdated, data); err != nil {
			return nil, err
		}
	} else if s.Bus != nil {
		s.Bus.Publish(web.EventTaskUpdated, data)
	}
	return &pb.ReportTaskEventResponse{}, nil
}
