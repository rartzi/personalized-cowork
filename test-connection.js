#!/usr/bin/env node

/**
 * Diagnostic script to test connectivity to TrueFoundry API
 * Run with: node test-connection.js
 */

require('dotenv').config();

async function testConnection() {
  const apiKey = process.env.AZ_AI_KEY || process.env.AI_GATEWAY_SECRET;

  if (!apiKey) {
    console.error('❌ No API key found. Set AZ_AI_KEY in .env file');
    process.exit(1);
  }

  console.log('🔍 Testing connectivity to TrueFoundry API...\n');

  // Test 1: Control Plane API
  console.log('Test 1: TrueFoundry Control Plane API');
  console.log('Endpoint: https://app.truefoundry.com/api/svc/v1/mcp-servers');

  try {
    const response = await fetch('https://app.truefoundry.com/api/svc/v1/mcp-servers?limit=10', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
    });

    console.log(`Status: ${response.status} ${response.statusText}`);

    if (response.ok) {
      const data = await response.json();
      console.log('✅ Connection successful!');
      console.log(`Found ${data.data?.length || 0} MCP servers`);

      if (data.data && data.data.length > 0) {
        console.log('\nMCP Servers:');
        for (const server of data.data) {
          const toolCount = server.tools?.length || 0;
          console.log(`  - ${server.fqn || server.id}: ${toolCount} tools`);
        }
      } else {
        console.log('ℹ️  No MCP servers configured');
        console.log('   Configure at: https://app.truefoundry.com/mcp-servers');
      }
    } else {
      console.log('❌ Request failed');
      const text = await response.text();
      console.log('Response:', text.substring(0, 200));
    }
  } catch (error) {
    console.log('❌ Connection failed');
    console.log('Error:', error.message);

    if (error.cause) {
      console.log('Cause:', error.cause);
    }

    console.log('\n💡 Troubleshooting:');
    console.log('  1. Check if https://app.truefoundry.com is accessible');
    console.log('  2. Verify API key is correct');
    console.log('  3. Check corporate proxy/firewall settings');
    console.log('  4. Try setting NODE_TLS_REJECT_UNAUTHORIZED=0 (only for testing)');
  }

  console.log('\n' + '='.repeat(60) + '\n');

  // Test 2: LLM Gateway
  console.log('Test 2: LLM Gateway API');
  const gatewayUrl = process.env.AZ_AI_GATEWAY || 'https://v1.ai-gw.astrazeneca.net/api/llm';
  console.log(`Endpoint: ${gatewayUrl}`);

  try {
    const response = await fetch(`${gatewayUrl}/models`, {
      method: 'GET',
      headers: {
        'Authorization': `JWT ${apiKey}`,
        'X-TFY-METADATA': '{}',
      },
    });

    console.log(`Status: ${response.status} ${response.statusText}`);

    if (response.ok) {
      console.log('✅ LLM Gateway accessible');
    } else {
      console.log('⚠️  LLM Gateway returned error (might be expected)');
    }
  } catch (error) {
    console.log('❌ LLM Gateway connection failed');
    console.log('Error:', error.message);
  }
}

testConnection().catch(console.error);
