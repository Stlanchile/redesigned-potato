from robot_gateway import HEARTBEAT, HEADER, IMAGE_TYPES, STREAM_TYPE


class CameraRoutes:
    def serve_robot(self, path):
        gateway = self.server.robot
        if path == '/api/robots':
            self.send_json(200, {'robots': [gateway.status()]})
            return
        prefix = '/api/robots/' + gateway.config.robot_id + '/'
        endpoint = path[len(prefix):] if path.startswith(prefix) else None
        if endpoint == 'status':
            self.send_json(200, gateway.status())
        elif endpoint not in ('frame', 'stream'):
            self.send_json(404, {'error': 'robot or endpoint not found'}, 'NOT_FOUND')
        elif not gateway.config.enabled:
            self.send_json(503, {'error': 'robot gateway is disabled'}, 'CAMERA_UNAVAILABLE')
        elif self.server.protect_camera and not self.operator_authorized():
            self.send_json(403, {'error': '现场相机需要操作员授权'})
        elif endpoint == 'stream':
            self.serve_robot_stream(gateway)
        else:
            frame = gateway.latest()
            if frame is None:
                self.send_json(503, {'error': 'no fresh robot frame available'}, 'CAMERA_UNAVAILABLE')
                return
            self.send_response(200)
            self.send_header('Content-Type', IMAGE_TYPES[frame.kind][1])
            self.send_header('Content-Length', str(len(frame.data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('X-Frame-Sequence', str(frame.sequence))
            self.send_header('X-Frame-Received-At', frame.received_at)
            self.end_headers()
            self.wfile.write(frame.data)

    def serve_robot_stream(self, gateway):
        self.close_connection = True
        self.connection.settimeout(5)
        try:
            self.send_response(200)
            self.send_header('Content-Type', STREAM_TYPE)
            self.send_header('Cache-Control', 'no-store, no-transform')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('X-Accel-Buffering', 'no')
            self.send_header('Connection', 'close')
            self.streaming = True
            self.end_headers()
            sequence = 0
            while not self.server.protect_camera or self.operator_authorized():
                frame, stopped = gateway.wait_for_frame(sequence, timeout=1)
                if stopped:
                    break
                if frame is None:
                    self.wfile.write(HEARTBEAT)
                else:
                    self.wfile.write(HEADER.pack(frame.kind, len(frame.data)))
                    self.wfile.write(frame.data)
                    sequence = frame.sequence
                    del frame
        except (ConnectionError, TimeoutError):
            self.interrupted = True
