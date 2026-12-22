<?php
require_once 'tests/units/Base.php';

use KanboardTests\units\Base;
use Kanboard\Plugin\LullGalaxy\Plugin;

class PluginTest extends Base
{
    private function json(): array
    {
        return json_decode((string) file_get_contents(__DIR__.'/../plugin.json'), true);
    }

    private function entries(): array
    {
        (new Plugin($this->container))->initialize();
        $listeners = $this->container['hook']->getListeners('lull:screensavers');
        $this->assertCount(1, $listeners);
        $this->assertIsCallable($listeners[0]);
        return [$listeners[0], call_user_func($listeners[0])];
    }

    public function testVersionMatchesPluginJson(): void
    {
        $json = $this->json();
        $this->assertSame('LullGalaxy', $json['name']);
        $this->assertSame($json['version'], (new Plugin($this->container))->getPluginVersion());
        $this->assertSame('LullGalaxy', (new Plugin($this->container))->getPluginName());
    }

    public function testRequiresLullInTheShapeModMenuReads(): void
    {
        $json = $this->json();
        // array_column() is [] for the silently dropped object-map form.
        $this->assertSame(['Lull'], array_column($json['requires'], 'plugin'));
        $this->assertSame('0.1.0', $json['requires'][0]['min_version']);
        $this->assertMatchesRegularExpression('/^\d+\.\d+\.\d+$/', $json['requires'][0]['min_version']);
        $this->assertNotEmpty($json['requires'][0]['reason']);
    }

    public function testRegistersTheGalaxySaverWithLull(): void
    {
        [, $entries] = $this->entries();
        $this->assertCount(1, $entries);
        $entry = $entries[0];

        $this->assertSame('galaxy', $entry['id']);
        $this->assertMatchesRegularExpression('/^[a-z][a-z0-9-]{1,31}$/', $entry['id']);
        $this->assertSame('Galaxy', $entry['name']);
        $this->assertSame('plugins/LullGalaxy/Assets/js/galaxy.js', $entry['module']);
        $this->assertSame('plugins/LullGalaxy/Assets/img/thumb.png', $entry['thumbnail']);
        $this->assertSame('plugins/LullGalaxy/spec.json', $entry['spec']);
        $this->assertSame($this->json()['version'], $entry['version']);
    }

    public function testEveryRegisteredPathIsAFileInsideThisPlugin(): void
    {
        [, $entries] = $this->entries();
        $root = realpath(__DIR__.'/..');
        foreach (['module', 'thumbnail', 'spec'] as $key) {
            $path = $entries[0][$key];
            $this->assertStringStartsWith('plugins/LullGalaxy/', $path, $key);
            $this->assertStringNotContainsString('..', $path, $key);
            $file = realpath($root.'/'.substr($path, strlen('plugins/LullGalaxy/')));
            $this->assertNotFalse($file, "$key exists");
            $this->assertStringStartsWith($root.DIRECTORY_SEPARATOR, $file, $key);
        }
    }

    // Lull attributes an entry to the plugin named by the listener's class namespace.
    public function testListenerBelongsToThisPluginsNamespace(): void
    {
        [$listener] = $this->entries();
        $scope = (new ReflectionFunction(Closure::fromCallable($listener)))->getClosureScopeClass();
        $this->assertNotNull($scope);
        $this->assertStringStartsWith('Kanboard\\Plugin\\LullGalaxy\\', $scope->getName());
    }

    public function testSpecMatchesTheEntryAndCarriesBudgets(): void
    {
        $spec = json_decode((string) file_get_contents(__DIR__.'/../spec.json'), true);
        $this->assertSame('galaxy', $spec['id']);
        $this->assertNotEmpty($spec['title']);
        $this->assertNotEmpty($spec['brief']);
        foreach ($spec['rubric'] as $item) {
            $this->assertSame(['id', 'text', 'weight', 'check'], array_keys($item));
            $this->assertContains($item['check'], ['auto', 'judge']);
            $this->assertGreaterThan(0, $item['weight']);
        }
        // Lull's eval scores only the auto ids in its catalog (Assets/js/eval/score.js) and adds
        // the budgets itself, so every auto item here must be one it can measure.
        $catalog = ['loads', 'no-errors', 'deterministic', 'seed-varies', 'no-leaks', 'stops-cleanly', 'reduced-motion', 'resize', 'non-blank'];
        foreach ($spec['rubric'] as $item) {
            if ($item['check'] === 'auto') {
                $this->assertContains($item['id'], $catalog, $item['id']);
            }
        }
        foreach (['fpsMin', 'frameMsP95', 'drawCallsMax', 'trianglesMax', 'heapGrowthMaxMB'] as $budget) {
            $this->assertIsNumeric($spec['budgets'][$budget], $budget);
        }
    }

    public function testModuleExportsTheSameIdAsTheEntry(): void
    {
        $js = (string) file_get_contents(__DIR__.'/../Assets/js/galaxy.js');
        $this->assertMatchesRegularExpression("/export default \\{ id: 'galaxy', create \\}/", $js);
    }
}
