<?php
require_once 'tests/units/Base.php';

use KanboardTests\units\Base;
use Kanboard\Plugin\LullGalaxy\Plugin;

class PluginTest extends Base
{
    private const ROOT = __DIR__.'/..';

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

    /** Every entry of the theme: id => [name, plays in rotation]. Out of rotation: the judges gave it under 60. */
    private const LINE_UP = [
        'galaxy' => ['Galaxy (Opus)', false],
        'galaxy-astra' => ['Galaxy (Astra)', true],
        'galaxy-fable' => ['Galaxy (Fable)', true],
        'galaxy-glm' => ['Galaxy (GLM)', false],
        'galaxy-muse' => ['Galaxy (Muse)', false],
    ];

    public function testRegistersEveryEntryOfTheTheme(): void
    {
        $entries = $this->entries()[1];
        $this->assertSame(array_keys(self::LINE_UP), array_column($entries, 'id'));
        foreach ($entries as $entry) {
            [$name, $rotation] = self::LINE_UP[$entry['id']];
            $this->assertSame($name, $entry['name']);
            $this->assertSame($rotation, $entry['rotation'], $entry['id']);
            $this->assertSame('galaxy', $entry['collection']);
            $this->assertSame($this->json()['version'], $entry['version']);
        }
    }

    public function testEveryRegisteredFileShipsWithThePlugin(): void
    {
        foreach ($this->entries()[1] as $entry) {
            foreach (['module', 'thumbnail', 'spec', 'meta'] as $kind) {
                $this->assertMatchesRegularExpression('#^plugins/LullGalaxy/[A-Za-z0-9_./-]+$#', $entry[$kind]);
                $this->assertStringNotContainsString('..', $entry[$kind]);
                $this->assertFileExists(self::ROOT.'/'.substr($entry[$kind], strlen('plugins/LullGalaxy/')), $entry['id'].' '.$kind);
            }
        }
    }

    /** What people see is what was judged: the entry's code is the trial's file, byte for byte. */
    public function testTrialEntriesShipTheJudgedCode(): void
    {
        foreach (glob(self::ROOT.'/entries/*/meta.json') as $file) {
            $dir = dirname($file);
            $this->assertSame(
                json_decode((string) file_get_contents($file), true)['module_sha256'],
                hash_file('sha256', $dir.'/galaxy.js'),
                basename($dir)
            );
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

    public function testLullAcceptsEveryEntryWithoutErrorsOrWarnings(): void
    {
        if (! class_exists(\Kanboard\Plugin\Lull\Model\SaverRegistry::class)) {
            $this->markTestSkipped('Lull is not installed next to this plugin.');
        }
        (new Plugin($this->container))->initialize();
        $registry = new \Kanboard\Plugin\Lull\Model\SaverRegistry($this->container, dirname(__DIR__, 2));
        $mine = array_filter($registry->all(), static fn (array $e) => $e['plugin'] === 'LullGalaxy');
        $this->assertCount(5, $mine);
        foreach ($mine as $entry) {
            $this->assertSame([], $entry['errors'], $entry['id']);
            $this->assertSame([], $entry['warnings'], $entry['id']);
            $this->assertNotEmpty($entry['meta']['model'], $entry['id']);
            $this->assertSame('v2', $entry['meta']['eval'], $entry['id'].': one eval version, so the scores compare');
            $this->assertSame($entry['meta']['score'] >= 60, $entry['rotation'], $entry['id']);
        }
    }
}
