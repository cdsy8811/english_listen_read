<?php

namespace Tests\Feature;

use App\Models\AppUser;
use Database\Seeders\RbacSeeder;
use Database\Seeders\SystemConfigSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class AppRegisterTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed([RbacSeeder::class, SystemConfigSeeder::class]);
    }

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'username' => 'student1',
            'password' => 'student123456',
            'nickname' => '小明',
            'device_id' => 'device-register-1',
            'device_name' => 'Pixel 8',
            'platform' => 'android',
            'app_version' => '1.0.0',
        ], $overrides);
    }

    public function test_app_can_register_and_receives_token(): void
    {
        $response = $this->postJson('/api/v1/auth/register', $this->payload())
            ->assertOk()
            ->assertJsonPath('code', 200)
            ->assertJsonPath('data.registered', true)
            ->assertJsonPath('data.user.username', 'student1')
            ->assertJsonPath('data.sync.cursor', 0);

        $this->assertNotEmpty($response->json('data.access_token'));
        $this->assertSame(1, AppUser::where('username', 'student1')->count());
        $this->assertDatabaseHas('app_devices', [
            'device_id' => 'device-register-1',
            'platform' => 'android',
        ]);
    }

    public function test_registered_token_can_push_sync_data(): void
    {
        $token = $this->postJson('/api/v1/auth/register', $this->payload())
            ->assertOk()
            ->json('data.access_token');

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/sync/push', [
                'changes' => [[
                    'entity' => 'practice_record',
                    'op' => 'upsert',
                    'id' => 'r_1',
                    'client_updated_at_ms' => (int) floor(microtime(true) * 1000),
                    'data' => [
                        'word_id' => 'w_1',
                        'mode' => '2.2',
                        'score' => 90,
                        'created_at' => (int) floor(microtime(true) * 1000),
                    ],
                ]],
            ])
            ->assertOk()
            ->assertJsonPath('data.results.0.status', 'applied');
    }

    public function test_duplicate_username_is_rejected(): void
    {
        $this->postJson('/api/v1/auth/register', $this->payload())->assertOk();

        $this->postJson('/api/v1/auth/register', $this->payload([
            'device_id' => 'device-register-2',
        ]))
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);
    }

    public function test_invalid_username_and_short_password_are_rejected(): void
    {
        $this->postJson('/api/v1/auth/register', $this->payload(['username' => '中文账号']))
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);

        $this->postJson('/api/v1/auth/register', $this->payload(['password' => '123']))
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);
    }

    public function test_invite_code_is_enforced_when_configured(): void
    {
        config(['app.app_register.invite_code' => 'orange-2026']);

        $this->postJson('/api/v1/auth/register', $this->payload())
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);

        $this->postJson('/api/v1/auth/register', $this->payload([
            'invite_code' => 'wrong',
            'device_id' => 'device-register-2',
        ]))
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);

        $this->postJson('/api/v1/auth/register', $this->payload([
            'invite_code' => 'orange-2026',
            'device_id' => 'device-register-3',
        ]))->assertOk();
    }

    public function test_registration_can_be_disabled(): void
    {
        config(['app.app_register.enabled' => false]);

        $this->postJson('/api/v1/auth/register', $this->payload())
            ->assertStatus(422)
            ->assertJsonPath('code', 3000);
    }

    public function test_unauthenticated_api_returns_json_even_without_accept_header(): void
    {
        $this->get('/api/v1/sync/status')
            ->assertStatus(401)
            ->assertJsonPath('code', 2000);
    }
}
