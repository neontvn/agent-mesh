package sidecar

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"time"

	"github.com/neontvn/agent-mesh/internal/circuit"
	"github.com/neontvn/agent-mesh/internal/dataplane"
	pb "github.com/neontvn/agent-mesh/proto/agentmesh/v1"
)

type Caller struct {
	cp      pb.ControlPlaneClient
	out     dataplane.Outbound
	breaker *circuit.Breaker
	from    string
}

func NewCaller(cp pb.ControlPlaneClient, out dataplane.Outbound, from string) *Caller {
	return &Caller{cp: cp, out: out, breaker: circuit.New(3, 15*time.Second), from: from}
}

func (c *Caller) Invoke(ctx context.Context, capability string, input []byte, meta map[string]string) ([]byte, error) {
	const maxAttempts = 5
	var lastErr error

	for attempt := 0; attempt < maxAttempts; attempt++ {
		selCtx, selCancel := context.WithTimeout(ctx, 5*time.Second)
		sel, err := c.cp.SelectTarget(selCtx, &pb.SelectTargetRequest{Capability: capability})
		selCancel()
		if err != nil {
			return nil, fmt.Errorf("select target for %q: %w", capability, err)
		}
		target := sel.Agent
		if c.breaker.IsOpen(target.AgentId) {
			lastErr = fmt.Errorf("circuit open for %s", target.AgentId)
			continue
		}

		invocationID, err := newInvocationID()
		if err != nil {
			return nil, fmt.Errorf("create invocation id: %w", err)
		}
		c.report(ctx, "started", invocationID, target.AgentId, capability, int64(len(input)), 0, false)

		invCtx, invCancel := context.WithTimeout(ctx, 30*time.Second)
		start := time.Now()
		out, err := c.out.Invoke(invCtx, target.Endpoint, capability, input, meta)
		invCancel()
		durationMs := time.Since(start).Milliseconds()
		if err != nil {
			lastErr = err
			c.breaker.RecordFailure(target.AgentId)
			c.report(ctx, "completed", invocationID, target.AgentId, capability, int64(len(input)), durationMs, false)
			continue
		}

		c.breaker.RecordSuccess(target.AgentId)
		c.report(ctx, "completed", invocationID, target.AgentId, capability, int64(len(input)), durationMs, true)
		return out, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no peer available")
	}
	return nil, fmt.Errorf("invoke %q failed after %d attempts: %w", capability, maxAttempts, lastErr)
}

func (c *Caller) report(ctx context.Context, phase, invocationID, peer, capability string, payloadBytes, durationMs int64, ok bool) {
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, _ = c.cp.ReportInvoke(rctx, &pb.ReportInvokeRequest{
		CallerId:     c.from,
		CalleeId:     peer,
		Capability:   capability,
		DurationMs:   durationMs,
		Ok:           ok,
		Method:       c.out.Method(),
		PayloadBytes: payloadBytes,
		Phase:        phase,
		InvocationId: invocationID,
	})
}

func newInvocationID() (string, error) {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(value[:]), nil
}
