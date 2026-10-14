import React, { useState, useEffect, useRef } from 'react';
import { Phone, Play, Square, AlertCircle, CheckCircle, Radio } from 'lucide-react';

interface Scenario {
  id: string;
  name: string;
  risk: string;
  description: string;
  duration: number;
}

interface CallEvent {
  time: number;
  type: string;
  [key: string]: any;
}

interface SimulationState {
  isRunning: boolean;
  callSid: string | null;
  events: CallEvent[];
  currentTime: number;
  finalScore: number | null;
  finalRisk: string | null;
}

const MockTwilioSimulator: React.FC = () => {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [selectedScenario, setSelectedScenario] = useState<string>('');
  const [simulation, setSimulation] = useState<SimulationState>({
    isRunning: false,
    callSid: null,
    events: [],
    currentTime: 0,
    finalScore: null,
    finalRisk: null
  });
  const [voiceCloneAlert, setVoiceCloneAlert] = useState<any>(null);
  
  const wsRef = useRef<WebSocket | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    fetchScenarios();
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  const fetchScenarios = async () => {
    try {
      const response = await fetch('http://localhost:8000/api/v1/mock-twilio/scenarios');
      const data = await response.json();
      setScenarios(data);
      if (data.length > 0) {
        setSelectedScenario(data[0].id);
      }
    } catch (error) {
      console.error('Failed to fetch scenarios:', error);
    }
  };

  const startSimulation = async () => {
    if (!selectedScenario) return;

    try {
      // Get call SID
      const response = await fetch(
        `http://localhost:8000/api/v1/mock-twilio/simulate/${selectedScenario}`,
        { method: 'POST' }
      );
      const data = await response.json();

      // Reset state
      setSimulation({
        isRunning: true,
        callSid: data.call_sid,
        events: [],
        currentTime: 0,
        finalScore: null,
        finalRisk: null
      });
      setVoiceCloneAlert(null);

      // Connect WebSocket
      const ws = new WebSocket(data.websocket_url);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ scenario: selectedScenario }));
      };

      ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        
        if (message.event === 'custom' && message.customEvent) {
          const customEvent = message.customEvent;
          
          setSimulation(prev => ({
            ...prev,
            events: [...prev.events, customEvent],
            currentTime: customEvent.time
          }));

          // Handle voice clone alert
          if (customEvent.type === 'voice_clone_alert') {
            setVoiceCloneAlert(customEvent);
          }

          // Handle final score
          if (customEvent.type === 'final_score') {
            setSimulation(prev => ({
              ...prev,
              finalScore: customEvent.score,
              finalRisk: customEvent.risk
            }));
          }
        }

        if (message.event === 'stop') {
          stopSimulation();
        }
      };

      ws.onerror = (error) => {
        console.error('WebSocket error:', error);
        stopSimulation();
      };

      // Start timer
      const startTime = Date.now();
      timerRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        setSimulation(prev => ({ ...prev, currentTime: elapsed }));
      }, 100);

    } catch (error) {
      console.error('Failed to start simulation:', error);
    }
  };

  const stopSimulation = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setSimulation(prev => ({ ...prev, isRunning: false }));
  };

  const getRiskColor = (risk: string) => {
    switch (risk.toUpperCase()) {
      case 'CRITICAL': return '#dc2626';
      case 'HIGH': return '#ea580c';
      case 'MEDIUM': return '#d97706';
      case 'LOW': return '#16a34a';
      default: return '#6b7280';
    }
  };

  const getRiskBgColor = (risk: string) => {
    switch (risk.toUpperCase()) {
      case 'CRITICAL': return '#fef2f2';
      case 'HIGH': return '#fff7ed';
      case 'MEDIUM': return '#fefce8';
      case 'LOW': return '#f0fdf4';
      default: return '#f9fafb';
    }
  };

  const selectedScenarioData = scenarios.find(s => s.id === selectedScenario);

  return (
    <div className="page-content" style={{ padding: '2rem', minHeight: '100vh', backgroundColor: '#f9fafb' }}>
      {/* Header */}
      <div className="page-heading" style={{ marginBottom: '2rem' }}>
        <div className="page-heading__icon-wrap" style={{ 
          backgroundColor: '#ffffff',
          border: '1px solid #e5e7eb',
          borderRadius: '12px',
          padding: '12px',
          marginRight: '1rem'
        }}>
          <Radio size={24} style={{ color: '#1f2937' }} />
        </div>
        <div>
          <h1 style={{ fontSize: '1.875rem', fontWeight: '700', color: '#111827', margin: 0 }}>
            Mock Simulator
          </h1>
          <p style={{ fontSize: '0.875rem', color: '#6b7280', marginTop: '0.25rem' }}>
            Test fraud detection with realistic call scenarios
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
        {/* Sidebar */}
        <div style={{ 
          width: '340px',
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          border: '1px solid #e5e7eb',
          padding: '1.5rem',
          height: 'fit-content'
        }}>
          <h2 style={{ fontSize: '1.125rem', fontWeight: '600', color: '#111827', marginBottom: '1rem' }}>
            Scenario Selection
          </h2>
          
          <div style={{ marginBottom: '1.5rem' }}>
            <label style={{ 
              display: 'block',
              fontSize: '0.875rem',
              fontWeight: '500',
              color: '#374151',
              marginBottom: '0.5rem'
            }}>
              Choose a scenario
            </label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              disabled={simulation.isRunning}
              style={{
                width: '100%',
                padding: '0.625rem',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                fontSize: '0.875rem',
                color: '#111827',
                backgroundColor: '#ffffff',
                cursor: simulation.isRunning ? 'not-allowed' : 'pointer',
                opacity: simulation.isRunning ? 0.6 : 1
              }}
            >
              {scenarios.map((scenario) => (
                <option key={scenario.id} value={scenario.id}>
                  {scenario.name}
                </option>
              ))}
            </select>
          </div>

          {selectedScenarioData && (
            <div style={{
              padding: '1rem',
              backgroundColor: getRiskBgColor(selectedScenarioData.risk),
              borderRadius: '8px',
              marginBottom: '1.5rem'
            }}>
              <div style={{ 
                display: 'inline-block',
                padding: '0.25rem 0.625rem',
                borderRadius: '4px',
                fontSize: '0.75rem',
                fontWeight: '600',
                color: getRiskColor(selectedScenarioData.risk),
                backgroundColor: '#ffffff',
                border: `1px solid ${getRiskColor(selectedScenarioData.risk)}20`,
                marginBottom: '0.5rem'
              }}>
                {selectedScenarioData.risk} RISK
              </div>
              <p style={{ fontSize: '0.875rem', color: '#374151', margin: 0 }}>
                {selectedScenarioData.description}
              </p>
              <p style={{ fontSize: '0.75rem', color: '#6b7280', marginTop: '0.5rem', margin: 0 }}>
                Duration: {selectedScenarioData.duration}s
              </p>
            </div>
          )}

          <button
            onClick={simulation.isRunning ? stopSimulation : startSimulation}
            disabled={!selectedScenario}
            style={{
              width: '100%',
              padding: '0.75rem 1rem',
              backgroundColor: simulation.isRunning ? '#dc2626' : '#2563eb',
              color: '#ffffff',
              border: 'none',
              borderRadius: '8px',
              fontSize: '0.875rem',
              fontWeight: '600',
              cursor: !selectedScenario ? 'not-allowed' : 'pointer',
              opacity: !selectedScenario ? 0.5 : 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
              transition: 'background-color 0.2s'
            }}
            onMouseEnter={(e) => {
              if (selectedScenario) {
                e.currentTarget.style.backgroundColor = simulation.isRunning ? '#b91c1c' : '#1d4ed8';
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = simulation.isRunning ? '#dc2626' : '#2563eb';
            }}
          >
            {simulation.isRunning ? (
              <>
                <Square size={16} fill="currentColor" />
                Stop Simulation
              </>
            ) : (
              <>
                <Play size={16} fill="currentColor" />
                Start Simulation
              </>
            )}
          </button>

          {simulation.isRunning && (
            <div style={{ 
              marginTop: '1rem',
              padding: '0.75rem',
              backgroundColor: '#f0fdf4',
              border: '1px solid #bbf7d0',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem'
            }}>
              <div style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: '#16a34a',
                animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite'
              }} />
              <span style={{ fontSize: '0.875rem', color: '#166534', fontWeight: '500' }}>
                Call in progress... {simulation.currentTime}s
              </span>
            </div>
          )}
        </div>

        {/* Main Content */}
        <div style={{ flex: 1, minWidth: '600px' }}>
          {/* Voice Clone Alert */}
          {voiceCloneAlert && (
            <div style={{
              padding: '1.5rem',
              backgroundColor: '#fffbeb',
              border: '2px solid #fbbf24',
              borderRadius: '12px',
              marginBottom: '1.5rem'
            }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '1rem' }}>
                <div style={{
                  padding: '0.5rem',
                  backgroundColor: '#fef3c7',
                  borderRadius: '8px'
                }}>
                  <AlertCircle size={24} style={{ color: '#d97706' }} />
                </div>
                <div style={{ flex: 1 }}>
                  <h3 style={{ 
                    fontSize: '1.125rem',
                    fontWeight: '700',
                    color: '#92400e',
                    margin: 0,
                    marginBottom: '0.5rem'
                  }}>
                    {voiceCloneAlert.message}
                  </h3>
                  <p style={{ 
                    fontSize: '0.875rem',
                    color: '#78350f',
                    margin: 0,
                    marginBottom: '0.75rem'
                  }}>
                    {voiceCloneAlert.explanation}
                  </p>
                  <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                    <div style={{
                      padding: '0.5rem 0.75rem',
                      backgroundColor: '#ffffff',
                      border: '1px solid #fbbf24',
                      borderRadius: '6px'
                    }}>
                      <span style={{ fontSize: '0.75rem', color: '#78350f', fontWeight: '500' }}>
                        Detection Method: {voiceCloneAlert.method}
                      </span>
                    </div>
                    <div style={{
                      padding: '0.5rem 0.75rem',
                      backgroundColor: '#ffffff',
                      border: '1px solid #fbbf24',
                      borderRadius: '6px'
                    }}>
                      <span style={{ fontSize: '0.75rem', color: '#78350f', fontWeight: '500' }}>
                        Confidence: {(voiceCloneAlert.confidence * 100).toFixed(0)}%
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Events Timeline */}
          <div style={{
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e5e7eb',
            padding: '1.5rem'
          }}>
            <h2 style={{ 
              fontSize: '1.125rem',
              fontWeight: '600',
              color: '#111827',
              marginBottom: '1rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem'
            }}>
              <Phone size={20} style={{ color: '#6b7280' }} />
              Call Events Timeline
            </h2>

            {simulation.events.length === 0 ? (
              <div style={{
                padding: '3rem 1rem',
                textAlign: 'center',
                color: '#9ca3af'
              }}>
                <Radio size={48} style={{ margin: '0 auto 1rem', opacity: 0.3 }} />
                <p style={{ fontSize: '0.875rem', margin: 0 }}>
                  {simulation.isRunning 
                    ? 'Waiting for call events...' 
                    : 'Select a scenario and click Start Simulation'
                  }
                </p>
              </div>
            ) : (
              <div style={{ maxHeight: '600px', overflowY: 'auto' }}>
                {simulation.events.map((event, index) => (
                  <div
                    key={index}
                    style={{
                      padding: '0.875rem',
                      marginBottom: '0.5rem',
                      backgroundColor: '#f9fafb',
                      border: '1px solid #e5e7eb',
                      borderRadius: '8px',
                      fontSize: '0.875rem'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.25rem' }}>
                      <span style={{
                        display: 'inline-block',
                        padding: '0.125rem 0.5rem',
                        backgroundColor: '#e5e7eb',
                        borderRadius: '4px',
                        fontSize: '0.75rem',
                        fontWeight: '600',
                        color: '#374151'
                      }}>
                        {event.time}s
                      </span>
                      <span style={{
                        fontWeight: '600',
                        color: '#111827',
                        textTransform: 'capitalize'
                      }}>
                        {event.type.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div style={{ color: '#6b7280', marginLeft: '3.5rem' }}>
                      {event.text && <p style={{ margin: 0 }}>"{event.text}"</p>}
                      {event.message && <p style={{ margin: 0 }}>{event.message}</p>}
                      {event.category && (
                        <p style={{ margin: 0 }}>
                          Category: {event.category} | Score: {(event.score * 100).toFixed(0)}%
                        </p>
                      )}
                      {event.level && (
                        <p style={{ margin: 0 }}>Level: {event.level}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Final Score */}
            {simulation.finalScore !== null && (
              <div style={{
                marginTop: '1.5rem',
                padding: '1.25rem',
                backgroundColor: getRiskBgColor(simulation.finalRisk || 'LOW'),
                border: `2px solid ${getRiskColor(simulation.finalRisk || 'LOW')}`,
                borderRadius: '8px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    {simulation.finalRisk === 'LOW' ? (
                      <CheckCircle size={24} style={{ color: getRiskColor(simulation.finalRisk) }} />
                    ) : (
                      <AlertCircle size={24} style={{ color: getRiskColor(simulation.finalRisk) }} />
                    )}
                    <div>
                      <h3 style={{ 
                        fontSize: '1rem',
                        fontWeight: '700',
                        color: getRiskColor(simulation.finalRisk || 'LOW'),
                        margin: 0
                      }}>
                        Final Assessment
                      </h3>
                      <p style={{ fontSize: '0.875rem', color: '#6b7280', margin: 0 }}>
                        Call analysis complete
                      </p>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{
                      fontSize: '1.875rem',
                      fontWeight: '700',
                      color: getRiskColor(simulation.finalRisk || 'LOW')
                    }}>
                      {(simulation.finalScore * 100).toFixed(0)}%
                    </div>
                    <div style={{
                      fontSize: '0.75rem',
                      fontWeight: '600',
                      color: getRiskColor(simulation.finalRisk || 'LOW')
                    }}>
                      {simulation.finalRisk} RISK
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.5; }
        }
      `}</style>
    </div>
  );
};

export default MockTwilioSimulator;
