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

package web

import (
	"context"

	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	"github.com/neontvn/agent-mesh/internal/dataplane/a2adp"
	"github.com/neontvn/agent-mesh/internal/sidecar"
	pb "github.com/neontvn/agent-mesh/proto/agentmesh/v1"
)

// A2ADemoInvoker adapts dashboard requests to the mesh's normal caller path.
// It selects a healthy target through the control plane and invokes that
// target over the A2A data plane; it does not shell out to the sidecar CLI.
type A2ADemoInvoker struct {
	connection *grpc.ClientConn
	control    pb.ControlPlaneClient
	outbound   *a2adp.Client
}

func NewA2ADemoInvoker(controlPlaneAddress string) (*A2ADemoInvoker, error) {
	connection, err := grpc.NewClient(
		controlPlaneAddress,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithStatsHandler(otelgrpc.NewClientHandler()),
	)
	if err != nil {
		return nil, err
	}
	return &A2ADemoInvoker{
		connection: connection,
		control:    pb.NewControlPlaneClient(connection),
		outbound:   a2adp.NewClient(),
	}, nil
}

func (i *A2ADemoInvoker) Invoke(
	ctx context.Context,
	capability string,
	payload []byte,
	caller string,
) ([]byte, error) {
	return sidecar.NewCaller(i.control, i.outbound, caller).Invoke(ctx, capability, payload, nil)
}

func (i *A2ADemoInvoker) Close() error {
	_ = i.outbound.Close()
	return i.connection.Close()
}
